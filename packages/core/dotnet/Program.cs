using System.Runtime.InteropServices.JavaScript;
using System.Reflection;
using System.Text.Json;
using Microsoft.Boogie;
using Microsoft.Dafny;

namespace DafnyBrowser;

public static partial class BrowserApi {
  // Dafny's frontend contains static mutable state. A single worker may receive
  // overlapping messages, so serialize all calls into the pipeline.
  private static readonly SemaphoreSlim PipelineLock = new(1, 1);
  private static IReadOnlyList<SmtTranscriptEntry> lastSmtTranscript = [];

  [JSExport]
  public static async Task<string> Parse(string source, string? project) {
    await PipelineLock.WaitAsync();
    try {
      var files = new SourceFiles(source, project);
      var (options, reporter, _) = CreatePipeline();
      var (_, stage) = await ParseAndResolve(files, options, reporter);
      return JsonSerializer.Serialize(new ParseResult(
        !reporter.HasErrors,
        stage,
        reporter.ErrorCount,
        ReporterDiagnostics(reporter, files).ToArray()
      ), JsonOptions);
    } catch (Exception exception) {
      return JsonSerializer.Serialize(ParseException(exception), JsonOptions);
    } finally {
      PipelineLock.Release();
    }
  }

  // Translate the program to JavaScript the way `dafny translate js
  // --include-runtime` does (the string-building path of the CLI driver,
  // minus the file writing): the returned text plus callToMain is exactly
  // what `dafny run` pipes into node's stdin — here the caller feeds it to
  // the browser's own JS engine. Verification is the caller's business
  // (`dafny run` verifies first, too).
  [JSExport]
  public static async Task<string> CompileToJs(string source, string? project) {
    await PipelineLock.WaitAsync();
    try {
      var files = new SourceFiles(source, project);
      var (options, reporter, _) = CreatePipeline();
      // IncludeRuntime defaults to TRUE (the internal --include-runtime
      // registered for execution); clear it — the code generator would fetch
      // the runtime from DafnyPipeline.dll, which is not shipped. The embedded
      // copy is prepended below instead: same text, same leading position.
      options.IncludeRuntime = false;
      options.Backend = new Microsoft.Dafny.Compilers.JavaScriptBackend(options);

      var (dafnyProgram, stage) = await ParseAndResolve(files, options, reporter);
      if (dafnyProgram == null || reporter.HasErrors) {
        return CompileJson(false, stage, false, null, null, reporter, files);
      }

      foreach (var rewriter in RewriterCollection.GetRewriters(reporter, dafnyProgram)) {
        rewriter.PostVerification(dafnyProgram);
      }

      var compiler = options.Backend;
      compiler.OnPreCompile(reporter, new System.Collections.ObjectModel.ReadOnlyCollection<string>([]));
      var hasMain = Microsoft.Dafny.Compilers.SinglePassCodeGenerator.HasMain(dafnyProgram, out var mainMethod);
      if (hasMain) {
        mainMethod.IsEntryPoint = true;
        dafnyProgram.MainMethod = mainMethod;
      }

      // The CLI wraps this call in LargeStackFactory (a big-stack thread);
      // browser-wasm calls it directly and accepts the same deep-recursion
      // ceiling the Mono interpreter already imposes elsewhere.
      var output = new ConcreteSyntaxTree();
      compiler.Compile(dafnyProgram, "main.dfy", output);
      var textWriter = new StringWriter();
      output.Render(textWriter, 0, new WriterState(), new Queue<FileSyntax>(), compiler.TargetIndentSize);

      string? callToMain = null;
      if (hasMain) {
        var callTree = new ConcreteSyntaxTree();
        compiler.EmitCallToMain(mainMethod, "main", callTree);
        callToMain = callTree.MakeString(compiler.TargetIndentSize);
      }

      if (reporter.HasErrors || reporter.FailCompilation) {
        return CompileJson(false, "compilation", hasMain, null, null, reporter, files);
      }
      using var runtimeStream = Assembly.GetExecutingAssembly()
        .GetManifestResourceStream("DafnyBrowser.DafnyRuntime.js")
        ?? throw new InvalidOperationException("The embedded Dafny JS runtime is missing.");
      var runtimeJs = new StreamReader(runtimeStream).ReadToEnd();
      return CompileJson(true, "compiled", hasMain,
        runtimeJs + "\n" + textWriter.ToString(), callToMain, reporter, files);
    } catch (UnsupportedFeatureException unsupported) {
      return JsonSerializer.Serialize(new CompileResult(false, "compilation", false, null, null, 1,
        [new BrowserDiagnostic("error", "compiler", unsupported.Message,
          unsupported.Token?.line, unsupported.Token?.col)]), JsonOptions);
    } catch (Exception exception) {
      return JsonSerializer.Serialize(new CompileResult(false, "exception", false, null, null, 1,
        [new BrowserDiagnostic("error", "runtime", exception.ToString(), null, null)]), JsonOptions);
    } finally {
      PipelineLock.Release();
    }
  }

  private static string CompileJson(bool ok, string stage, bool hasMain, string? js, string? callToMain,
    BatchErrorReporter reporter, SourceFiles files) {
    return JsonSerializer.Serialize(new CompileResult(ok, stage, hasMain, js, callToMain,
      reporter.ErrorCount, ReporterDiagnostics(reporter, files).ToArray()), JsonOptions);
  }

  [JSExport]
  public static string GetLastSmtTranscript() {
    return JsonSerializer.Serialize(lastSmtTranscript, JsonOptions);
  }

  // The Boogie program the last verification translated to — the readable
  // middle layer between Dafny and the SMT queries. Prelude declarations
  // (DafnyPrelude.bpl axiomatization, constant for every program) are
  // filtered out by source token; what remains is the program-specific
  // translation.
  [JSExport]
  public static string GetLastBoogie() {
    return JsonSerializer.Serialize(lastBoogieText, JsonOptions);
  }

  private static string lastBoogieText = "";

  private static string RenderBoogie(
    IEnumerable<Tuple<string, Microsoft.Boogie.Program>> programs, DafnyOptions options) {
    try {
      var writer = new StringWriter();
      foreach (var (moduleName, boogieProgram) in programs) {
        writer.WriteLine($"// ============ Boogie translation: module {moduleName} ============");
        var tokenWriter = new Microsoft.Boogie.TokenTextWriter("<buffer>", writer, false, false, options);
        foreach (var declaration in boogieProgram.TopLevelDeclarations) {
          var file = declaration.tok?.filename;
          if (file != null && file.EndsWith("DafnyPrelude.bpl")) {
            continue;
          }
          declaration.Emit(tokenWriter, 0);
          writer.WriteLine();
        }
      }
      return writer.ToString();
    } catch (Exception exception) {
      // Printing is diagnostics-only; it must never break verification.
      return "// could not print the Boogie program: " + exception.Message;
    }
  }

  // Diagnostic for the inline tier's assembly trimming: which assemblies are
  // actually loaded after exercising the pipeline.
  [JSExport]
  public static string GetLoadedAssemblies() {
    return JsonSerializer.Serialize(AppDomain.CurrentDomain.GetAssemblies()
      .Where(assembly => !assembly.IsDynamic)
      .Select(assembly => assembly.GetName().Name)
      .OrderBy(name => name)
      .ToArray());
  }

  private static (DafnyOptions Options, BatchErrorReporter Reporter, DafnyConsolePrinter Printer) CreatePipeline() {
    // Dafny's legacy option registry is populated by this static constructor.
    // It must run before Parse applies defaults, or the first request silently
    // uses different defaults (notably the legacy type-inference engine).
    CommonOptionBag.EnsureStaticConstructorHasRun();
    var options = new DafnyOptions(TextReader.Null, TextWriter.Null, TextWriter.Null) {
      // Seed this before command-line defaults are applied. Boogie's normal
      // default dynamically loads Boogie.Provers.SMTLib from an assembly path,
      // but WebCIL assemblies do not have a usable Assembly.Location.
      TheProverFactory = new Microsoft.Boogie.SMTLib.Factory()
    };
    if (!options.Parse([])) {
      throw new InvalidOperationException("Could not initialize Dafny browser options.");
    }
    // Match the `dafny verify` CLI defaults OF THE PINNED VERSION — these
    // are per-version facts, not constants: at v4.11.0 the CLI still
    // defaults to the legacy type system (TypeSystemRefresh/GeneralNewtypes
    // false, GeneralTraits Legacy); post-4.11 master flips all three. Any
    // re-pin must re-read CommonOptionBag and re-run the differential suite
    // (prototype/test/differential/) against a native build of the same
    // commit — that suite is the arbiter, not this comment.
    options.Set(CommonOptionBag.TypeSystemRefresh, false);
    options.Set(CommonOptionBag.GeneralNewtypes, false);
    options.Set(CommonOptionBag.GeneralTraits, CommonOptionBag.GeneralTraitsOptions.Legacy);
    // The CLI's --relax-definite-assignment defaults to false at all pins
    // considered, and its binding maps that to level 4; the legacy property
    // default is the relaxed level 1. Found differentially: the browser
    // silently accepted 37 official-suite programs that `dafny verify`
    // rejects with definite-assignment errors.
    options.DefiniteAssignmentLevel = 4;
    // BoogieOptionBag.VerificationTimeLimit defaults to 30 (seconds, per
    // obligation) in the modern CLI; the legacy property default is 0 (no
    // limit). Found differentially: native reports "timed out after 30
    // seconds" where the browser hung indefinitely.
    options.TimeLimit = 30;
    options.UsingNewCli = true;
    options.VcsCores = 1;
    // Diagnostics are returned structurally below. Silent mode prevents the
    // console printer from touching unsupported browser console-color APIs.
    options.Verbosity = CoreOptions.VerbosityLevel.Silent;
    options.DafnyPrelude = EnsureDafnyPrelude();
    // Both solver tiers ship Z3 4.16.0 (the version Dafny 4.11 packages and
    // Homebrew links), so Boogie's SMT encoding is tuned for it. Keep this in
    // lockstep with the z3-solver npm pin and the z3-inline release tag.
    options.SetZ3Options(new Version(4, 16, 0));
    var printer = new DafnyConsolePrinter(options);
    options.Printer = printer;
    return (options, new BatchErrorReporter(options), printer);
  }

  private static string EnsureDafnyPrelude() {
    var path = Path.Combine(Path.GetTempPath(), "DafnyPrelude.bpl");
    if (File.Exists(path)) {
      return path;
    }

    using var input = Assembly.GetExecutingAssembly()
      .GetManifestResourceStream("DafnyBrowser.DafnyPrelude.bpl")
      ?? throw new InvalidOperationException("The embedded Dafny prelude is missing.");
    using var output = File.Create(path);
    input.CopyTo(output);
    return path;
  }

  private static async Task<(Microsoft.Dafny.Program? Program, string Stage)> ParseAndResolve(
    SourceFiles files, DafnyOptions options, BatchErrorReporter reporter) {
    Microsoft.Dafny.Type.ResetScopes();
    var program = await files.Parse(reporter);
    if (reporter.HasErrors) {
      return (program, "parse");
    }

    await new ProgramResolver(program).Resolve(CancellationToken.None);
    return (program, reporter.HasErrors ? "resolution" : "resolved");
  }

  private static IEnumerable<BrowserDiagnostic> ReporterDiagnostics(BatchErrorReporter reporter,
    SourceFiles files) {
    return reporter.AllMessages.Select(diagnostic => new BrowserDiagnostic(
      diagnostic.Level.ToString().ToLowerInvariant(),
      diagnostic.Source.ToString().ToLowerInvariant(),
      diagnostic.Message,
      diagnostic.Range.StartToken.line,
      diagnostic.Range.StartToken.col,
      null,
      EndOf(diagnostic.Range)
    ) {
      File = files.OtherName(diagnostic.Range.Uri),
      Related = NullIfEmpty(diagnostic.RelatedInformation
        .Where(related => files.Contains(related.Range.Uri) && related.Range.StartToken.line > 0)
        .Select(related => new RelatedLocation(related.Message, Span(related.Range), files.OtherName(related.Range.Uri)))
        .ToList())
    });
  }

  private static ParseResult ParseException(Exception exception) {
    return new ParseResult(false, "exception", 1,
      [new BrowserDiagnostic("error", "runtime", exception.ToString(), null, null)]);
  }

  private static readonly JsonSerializerOptions JsonOptions = new() {
    PropertyNamingPolicy = JsonNamingPolicy.CamelCase
  };
}

public sealed record BrowserDiagnostic(
  string Severity,
  string Source,
  string Message,
  int? Line,
  int? Column,
  [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
  IReadOnlyList<CounterexampleState>? Counterexample = null,
  [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
  SourcePosition? End = null
) {
  // The file the location is in, when it is not the source of the request.
  [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
  public string? File { get; init; }

  // Other places that explain the diagnostic, such as the contract that could not be proved.
  [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
  public IReadOnlyList<RelatedLocation>? Related { get; init; }

  // What could not be proved, written for the place of the diagnostic.
  [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
  public string? Condition { get; init; }

  // Edits that may solve the problem.
  [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
  public IReadOnlyList<SuggestedFix>? Fixes { get; init; }
}

public sealed record CounterexampleState(
  string Name,
  int Line,
  int Column,
  bool IsInitial,
  string Assumption
);

public sealed record CompileResult(
  bool Ok,
  string Stage,
  bool HasMain,
  string? Js,
  string? CallToMain,
  int ErrorCount,
  IReadOnlyList<BrowserDiagnostic> Diagnostics
);

public sealed record ParseResult(
  bool Parsed,
  string Stage,
  int ErrorCount,
  IReadOnlyList<BrowserDiagnostic> Diagnostics
);

public sealed record VerificationResult(
  bool Verified,
  int VerifiedCount,
  int ErrorCount,
  IReadOnlyList<BrowserDiagnostic> Diagnostics,
  string Stage,
  int SmtExchangeCount,
  IReadOnlyList<DeclarationResult> Declarations
);

public static class Program {
  public static void Main() {
  }
}
