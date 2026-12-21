using System.Runtime.InteropServices.JavaScript;
using System.Text.Json.Serialization;
using Microsoft.Boogie;
using Microsoft.Dafny;
using VC;

namespace DafnyBrowser;

public static partial class BrowserApi {
  // timeLimitSeconds > 0 overrides `--verification-time-limit`; 0 keeps the
  // CLI default (30 s per obligation at v4.11.0, set in CreatePipeline);
  // -1 removes the limit entirely.
  //
  // extractCounterexamples asks Z3 for a model on each failed assertion and
  // renders it through Dafny's own counterexample machinery (DafnyModel).
  // Opt-in because it changes the SMT exchange (get-model requests), which
  // the fidelity suite deliberately runs without.
  // readableNames turns off Boogie's identifier normalization so the SMT
  // transcript and Boogie program show real names (y#0,
  // _module.__default.Abs) instead of $generated@@N. Exploration-only: it
  // changes the SMT bytes, so the fidelity-guarded default keeps
  // normalization on, exactly like the native CLI.
  // isolateAssertions maps to `dafny verify --isolate-assertions`
  // (VcsSplitOnEveryAssert): one proof obligation per assertion instead of
  // one per method — exploration mode, like readableNames.
  [JSExport]
  public static async Task<string> Verify(string source, string? project, int timeLimitSeconds,
    bool extractCounterexamples, bool readableNames, bool isolateAssertions) {
    await PipelineLock.WaitAsync();
    lastBoogieText = "";
    var transcript = new SmtTranscriptRecorder();
    try {
      var files = new SourceFiles(source, project);
      var (options, reporter, printer) = CreatePipeline();
      options.CreateSolver = (_, _) => new BrowserSmtSolver(transcript);
      if (extractCounterexamples) {
        // What `dafny verify --extract-counterexample` sets: EnhancedErrorMessages
        // makes Boogie request models (ExpectingModel) for failing assertions.
        options.ExtractCounterexample = true;
        options.EnhancedErrorMessages = 1;
      }
      if (readableNames) {
        options.NormalizeNames = false;
      }
      if (isolateAssertions) {
        options.VcsSplitOnEveryAssert = true;
      }
      if (timeLimitSeconds > 0) {
        options.TimeLimit = (uint)timeLimitSeconds;
      } else if (timeLimitSeconds < 0) {
        options.TimeLimit = 0;
      }

      var (dafnyProgram, stage) = await ParseAndResolve(files, options, reporter);
      if (dafnyProgram == null || reporter.HasErrors) {
        return VerificationJson(false, 0, reporter.ErrorCount,
          ReporterDiagnostics(reporter, files), [], stage, transcript);
      }

      var translatedPrograms = BoogieGenerator.Translate(dafnyProgram, reporter).ToList();
      lastBoogieText = RenderBoogie(translatedPrograms, options);
      if (reporter.HasErrors) {
        return VerificationJson(false, 0, reporter.ErrorCount,
          ReporterDiagnostics(reporter, files), [], "translation", transcript);
      }

      var diagnostics = ReporterDiagnostics(reporter, files).ToList();
      var verifiedCount = 0;
      var verificationErrorCount = 0;
      var allVerified = true;

      using var engine = new ExecutionEngine(options, new EmptyVerificationResultCache(), TaskScheduler.Default);
      foreach (var (moduleName, boogieProgram) in translatedPrograms) {
        var (outcome, statistics) = await DafnyMain.BoogieOnce(
          reporter, options, TextWriter.Null, engine, "input.dfy", moduleName,
          boogieProgram, null);
        verifiedCount += statistics.VerifiedCount;
        verificationErrorCount += statistics.ErrorCount + statistics.InconclusiveCount +
                                  statistics.TimeoutCount + statistics.OutOfResourceCount +
                                  statistics.OutOfMemoryCount + statistics.SolverExceptionCount;
        allVerified &= DafnyMain.IsBoogieVerified(outcome, statistics);
      }

      // The bag has no order of its own.
      var results = printer.VerificationResults
        .OrderBy(entry => entry.Implementation.Tok.line).ThenBy(entry => entry.Implementation.Tok.col)
        .ThenBy(entry => entry.Implementation.Name, StringComparer.Ordinal).ToList();
      var suggestions = new FixFinder(dafnyProgram, options, files);
      diagnostics.AddRange(results.SelectMany(entry =>
        VerificationDiagnostics(entry, files, suggestions, options, extractCounterexamples)));
      if (!allVerified && diagnostics.All(diagnostic => diagnostic.Severity != "error")) {
        diagnostics.Add(new BrowserDiagnostic(
          "error", "verifier", "Verification did not complete successfully.", null, null));
      }

      return VerificationJson(
        allVerified && !reporter.HasErrors,
        verifiedCount,
        Math.Max(verificationErrorCount, diagnostics.Count(d => d.Severity == "error")),
        diagnostics,
        DeclarationResults(results, files),
        "verification",
        transcript);
    } catch (Exception exception) {
      return VerificationJson(false, 0, 1,
        [new BrowserDiagnostic("error", "runtime", exception.ToString(), null, null)], [],
        "exception", transcript);
    } finally {
      PipelineLock.Release();
    }
  }

  private static IEnumerable<BrowserDiagnostic> VerificationDiagnostics(DafnyConsolePrinter.ConsoleLogEntry logEntry,
    SourceFiles files, FixFinder suggestions, DafnyOptions options, bool extractCounterexamples) {
    foreach (var counterexample in logEntry.Result.Counterexamples) {
      var information = counterexample.CreateErrorInformation(logEntry.Result.Outcome, false);
      var token = BoogieGenerator.ToDafnyToken(information.Tok ?? counterexample.FailingAssert.tok);
      var condition = suggestions.ConditionOf(counterexample);
      yield return new BrowserDiagnostic(
        "error",
        "verifier",
        information.FullMsg,
        token.line,
        token.col,
        extractCounterexamples ? ExtractCounterexample(counterexample, options) : null,
        EndOf(token.ReportingRange)) {
        File = files.OtherName(token.Uri),
        Related = NullIfEmpty(RelatedLocations(information, token, files)),
        Condition = condition?.Text,
        Fixes = condition == null ? null : NullIfEmpty(suggestions.FixesFor(condition, token))
      };
    }

    var reason = logEntry.Result.Outcome switch {
      VcOutcome.TimedOut => $"timed out after {options.TimeLimit} seconds",
      VcOutcome.OutOfResource => "ran out of solver resources",
      VcOutcome.OutOfMemory => "ran out of memory",
      VcOutcome.SolverException => "failed because of a solver error",
      VcOutcome.Inconclusive => "was inconclusive",
      _ => null
    };
    if (reason != null) {
      var token = BoogieGenerator.ToDafnyToken(logEntry.Implementation.Tok);
      yield return new BrowserDiagnostic("error", "verifier", $"Verification of '{logEntry.Implementation.Name}' {reason}",
        token.line, token.col, null, EndOf(token.ReportingRange)) { File = files.OtherName(token.Uri) };
    }
  }

  // The same locations as ErrorReporterExtensions.ReportBoogieError.
  private static List<RelatedLocation> RelatedLocations(VCGeneration.ErrorInformation information, IOrigin token,
    SourceFiles files) {
    var result = new List<RelatedLocation>();

    void Add(TokenRange range, string? message) {
      if (files.Contains(range.Uri) && range.StartToken.line > 0) {
        result.Add(new RelatedLocation(message ?? "Related location", Span(range), files.OtherName(range.Uri)));
      }
    }

    void AddNested(IOrigin origin) {
      while (origin is OriginWrapper wrapper) {
        if (origin is NestedOrigin nested) {
          Add(nested.Inner.ReportingRange, nested.Message);
          origin = nested.Inner;
        } else {
          origin = wrapper.WrappedOrigin;
        }
      }
    }

    foreach (var auxiliary in information.Aux.Where(auxiliary => auxiliary.Category == "Related location")) {
      var related = BoogieGenerator.ToDafnyToken(auxiliary.Tok);
      Add(related.ReportingRange, auxiliary.Msg);
      AddNested(related);
    }
    AddNested(token);
    return result.Distinct().ToList();
  }

  // A declaration can be checked in several parts, such as "Abs (correctness)" and "Abs (well-formedness)".
  private static DeclarationResult[] DeclarationResults(IEnumerable<DafnyConsolePrinter.ConsoleLogEntry> results,
    SourceFiles files) {
    return results
      .Select(entry => (Entry: entry, Range: BoogieGenerator.ToDafnyToken(entry.Implementation.Tok).ReportingRange))
      .Where(item => files.Contains(item.Range.Uri) && item.Range.StartToken.line > 0)
      .GroupBy(item => (item.Range.Uri, Span(item.Range)))
      .Select(group => {
        var name = group.First().Entry.Implementation.Name;
        var suffix = name.LastIndexOf(" (", StringComparison.Ordinal);
        var outcomes = group.Select(item => item.Entry.Result.Outcome).ToList();
        var outcome = outcomes.Contains(VcOutcome.Errors) ? "failed"
          : outcomes.Contains(VcOutcome.TimedOut) ? "timeout"
          : outcomes.All(item => item == VcOutcome.Correct) ? "verified"
          : "inconclusive";
        return new DeclarationResult(
          suffix > 0 ? name[..suffix] : name,
          group.Key.Item2,
          files.OtherName(group.Key.Uri),
          outcome,
          (int)group.Sum(item => item.Entry.Result.RunTime.TotalMilliseconds),
          group.Sum(item => item.Entry.Result.VCResults.Sum(part => part.Asserts.Count)));
      }).ToArray();
  }

  private static IReadOnlyList<T>? NullIfEmpty<T>(IReadOnlyList<T> list) => list.Count == 0 ? null : list;

  /// <summary>
  /// Render a Boogie counterexample through Dafny's model interpretation
  /// (the same path as `dafny verify --extract-counterexample`): a sequence
  /// of execution states, each holding a Dafny assumption expression that
  /// constrains the variables in scope at that point. Model interpretation
  /// is heuristic and known-fragile upstream, so every step is fault-isolated.
  /// </summary>
  private static IReadOnlyList<CounterexampleState>? ExtractCounterexample(
    Microsoft.Boogie.Counterexample counterexample, DafnyOptions options) {
    if (counterexample.Model == null) {
      return null;
    }
    try {
      var model = new DafnyModel(counterexample.Model, options);
      model.AssignConcretePrimitiveValues();
      var states = new List<CounterexampleState>();
      foreach (var state in model.States) {
        if (!state.StateContainsPosition()) {
          continue;
        }
        try {
          var assumption = state.AsAssumption().ToString().Trim();
          states.Add(new CounterexampleState(
            state.FullStateName,
            state.GetLineId(),
            state.GetCharId(),
            state.IsInitialState,
            assumption));
        } catch {
          // Skip states the model interpreter cannot render.
        }
      }
      return states.Count > 0 ? states : null;
    } catch {
      return null;
    }
  }

  private static string VerificationJson(bool verified, int verifiedCount, int errorCount,
    IEnumerable<BrowserDiagnostic> diagnostics, IReadOnlyList<DeclarationResult> declarations, string stage,
    SmtTranscriptRecorder transcript) {
    lastSmtTranscript = transcript.Snapshot();
    return System.Text.Json.JsonSerializer.Serialize(new VerificationResult(
      verified, verifiedCount, errorCount, diagnostics.ToArray(), stage, transcript.ExchangeCount, declarations
    ), JsonOptions);
  }
}

public sealed record RelatedLocation(string Message, SourceSpan Range,
  [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? File);

/// <summary>An insertion that may make a failed proof succeed.</summary>
public sealed record SuggestedFix(string Title, int Line, int Column, string Text);

/// <summary>Outcome is "verified", "failed", "timeout" or "inconclusive".</summary>
public sealed record DeclarationResult(string Name, SourceSpan Range,
  [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? File,
  string Outcome, int Milliseconds, int AssertionCount);
