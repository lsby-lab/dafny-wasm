using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using Microsoft.Dafny;

namespace DafnyBrowser;

public static partial class BrowserApi {
  // Parses and resolves without verifying, and returns every symbol occurrence
  // of the source at once. Mirrors SymbolTable.cs of the Dafny language server.
  //
  // With sections, syntax errors do not end the query: the broken places are
  // completed or left out. The diagnostics still describe the original source.
  // sections is a JSON array of [firstLine, lineCount] for parts that are
  // complete on their own, so an error in one cannot affect another.
  [JSExport]
  public static async Task<string> Symbols(string source, string? project, string? sections) {
    await PipelineLock.WaitAsync();
    try {
      var files = new SourceFiles(source, project);
      var (options, reporter, _) = CreatePipeline();
      var (program, stage) = await ParseAndResolve(files, options, reporter);
      var diagnostics = ReporterDiagnostics(reporter, files).ToArray();
      var recovered = stage == "parse" && sections != null ? Recover(source, sections) : null;
      if (recovered != null) {
        (options, reporter, _) = CreatePipeline();
        (program, stage) = await ParseAndResolve(files.Repaired(recovered, RepairIncluded), options, reporter);
      }
      var symbols = program == null || stage == "parse" ? [] : CollectSymbols(program, options, files, reporter.HasErrors);
      if (recovered != null) {
        symbols = OnlyOriginal(symbols, source, recovered);
      }
      return JsonSerializer.Serialize(new SymbolResult(recovered == null && !reporter.HasErrors, stage,
        recovered != null, symbols, diagnostics), JsonOptions);
    } catch (Exception exception) {
      return JsonSerializer.Serialize(new SymbolResult(false, "exception", false, [],
        [new BrowserDiagnostic("error", "runtime", exception.ToString(), null, null)]), JsonOptions);
    } finally {
      PipelineLock.Release();
    }
  }

  // The sections of the last request. While typing, all but one stay the same.
  private static Dictionary<string, string?> recoveredSections = [];

  /// <summary>Repairs each section on its own and returns the whole source, or null when nothing is left.</summary>
  private static string? Recover(string source, string sections) {
    var lines = source.Split('\n');
    var recovery = CreateRecovery();
    var ranges = JsonSerializer.Deserialize<int[][]>(sections)!;
    if (ranges.Length == 0) {
      ranges = [[1, lines.Length]];
    }
    var current = new Dictionary<string, string?>();
    foreach (var range in ranges) {
      var (start, count) = (range[0] - 1, range[1]);
      var text = string.Join('\n', lines, start, count);
      if (!current.TryGetValue(text, out var result)) {
        result = recoveredSections.TryGetValue(text, out var known) ? known : recovery.Recover(text);
        current[text] = result;
      }
      var resultLines = result?.Split('\n');
      for (var index = 0; index < count; index++) {
        lines[start + index] = resultLines == null ? "" : resultLines[index];
      }
    }
    recoveredSections = current;
    return lines.All(string.IsNullOrWhiteSpace) ? null : string.Join('\n', lines);
  }

  // Included files that needed a repair. They change less often than the source.
  private static readonly Dictionary<string, string> RepairedFiles = [];

  private static string RepairIncluded(string text) {
    if (!RepairedFiles.TryGetValue(text, out var result)) {
      if (RepairedFiles.Count >= 100) {
        RepairedFiles.Clear();
      }
      RepairedFiles[text] = result = CreateRecovery().Recover(text) ?? "";
    }
    return result;
  }

  private static SourceRecovery CreateRecovery() {
    var options = CreatePipeline().Options;
    // Every file is repaired on its own.
    options.DisallowIncludes = true;
    return new SourceRecovery(text => FirstSyntaxError(text, options));
  }

  private static SourcePosition? FirstSyntaxError(string source, DafnyOptions options) {
    var reporter = new BatchErrorReporter(options);
    // The parser works on text in memory, so this completes synchronously.
    new SourceFiles(source, null).Parse(reporter).GetAwaiter().GetResult();
    return reporter.AllMessages.Where(message => message.Level == ErrorLevel.Error)
      .Select(message => new SourcePosition(Math.Max(1, message.Range.StartToken.line),
        Math.Max(1, message.Range.StartToken.col)))
      .MinBy(position => (position.Line, position.Column));
  }

  /// <summary>Drops symbols that only exist in the repaired text and hides the names it made up.</summary>
  private static SymbolOccurrence[] OnlyOriginal(SymbolOccurrence[] symbols, string source, string recovered) {
    var before = source.Split('\n');
    var after = recovered.Split('\n');

    bool IsOriginal(SourceSpan span) {
      for (var line = span.Line; line <= span.EndLine; line++) {
        var start = line == span.Line ? span.Column - 1 : 0;
        var end = line == span.EndLine ? span.EndColumn - 1 : after[line - 1].Length;
        if (end > before[line - 1].Length || end > after[line - 1].Length ||
            string.CompareOrdinal(before[line - 1], start, after[line - 1], start, end - start) != 0) {
          return false;
        }
      }
      return true;
    }

    return symbols.Where(symbol => IsOriginal(symbol.Range)).Select(symbol => symbol with {
      Description = symbol.Description?.Replace(SourceRecovery.Hole, "_"),
      Definition = symbol.Definition is { } definition && (definition.File != null || IsOriginal(definition))
        ? definition
        : null
    }).ToArray();
  }

  private static SymbolOccurrence[] CollectSymbols(Microsoft.Dafny.Program program, DafnyOptions options,
    SourceFiles files, bool hasErrors) {
    var visited = program.Visit(_ => true, _ => { }).ToList();
    if (hasErrors) {
      // A statement with an error loses its resolved form, but the names in it that are fine still have theirs.
      visited.AddRange(SyntaxTree.Descendants(program.DefaultModuleDef));
    }
    var found = new Dictionary<(int, int, int, int), SymbolOccurrence>();

    void Add(TokenRange range, IHasNavigationToken target, bool isDefinition) {
      if (range.Uri != files.Root || range.StartToken.line <= 0) {
        return;
      }
      var span = Span(range);
      var definition = target.NavigationRange;
      var own = files.Contains(definition.Uri) && definition.StartToken.line > 0;
      var symbol = target as ISymbol;
      string? description = null;
      try {
        description = symbol?.GetDescription(options);
      } catch {
        // Partially resolved nodes may not be printable.
      }
      found.TryAdd((span.Line, span.Column, span.EndLine, span.EndColumn), new SymbolOccurrence(
        span, symbol?.Kind?.ToString(), description, 
        own ? Span(definition) with { File = files.OtherName(definition.Uri) } : null, isDefinition));
    }

    foreach (var symbol in visited.OfType<ISymbol>()) {
      if (AutoGeneratedOrigin.Is(symbol.Origin) || symbol is AliasModuleDecl { HasAlias: false }) {
        continue;
      }
      Add(symbol.NavigationRange, symbol, true);
    }
    foreach (var node in visited.OfType<IHasReferences>()) {
      if (AutoGeneratedOrigin.Is(node.Origin)) {
        continue;
      }
      foreach (var reference in node.GetReferences() ?? []) {
        if (reference.Referred == null) {
          continue;
        }
        Add(reference.Referer, reference.Referred, false);
        // Pattern variables are not visited as nodes; reach them through their uses.
        if (reference.Referred is ISymbol referred && !AutoGeneratedOrigin.Is(referred.Origin)) {
          Add(referred.NavigationRange, referred, true);
        }
      }
    }
    return found.Values.OrderBy(s => s.Range.Line).ThenBy(s => s.Range.Column).ToArray();
  }

  // 1-based lines and columns in UTF-16 units; the end is exclusive.
  private static SourceSpan Span(TokenRange range) {
    var end = EndOf(range);
    return new SourceSpan(range.StartToken.line, range.StartToken.col, end.Line, end.Column);
  }

  private static SourcePosition EndOf(TokenRange range) {
    return new SourcePosition(range.EndToken.line, range.EndToken.col + range.EndToken.val.Length);
  }
}

public sealed record SourcePosition(int Line, int Column);

public sealed record SourceSpan(int Line, int Column, int EndLine, int EndColumn) {
  /// <summary>The file, when it is not the source of the request.</summary>
  [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
  public string? File { get; init; }
}

public sealed record SymbolOccurrence(SourceSpan Range, string? Kind, string? Description,
  SourceSpan? Definition, bool IsDefinition);

public sealed record SymbolResult(bool Resolved, string Stage, bool Recovered, IReadOnlyList<SymbolOccurrence> Symbols,
  IReadOnlyList<BrowserDiagnostic> Diagnostics);
