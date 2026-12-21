using System.Text;

namespace DafnyBrowser;

/// <summary>
/// Turns source text that is still being typed into text that parses, so the
/// rest of it can be resolved for editor features. Edits never move existing
/// code: text is only added at the end of a line or over whitespace, and only
/// removed by overwriting it with spaces.
/// </summary>
public sealed class SourceRecovery(Func<string, SourcePosition?> firstSyntaxError) {
  /// <summary>Stands in for a missing name. Unlikely to collide with user code.</summary>
  public const string Hole = "dafnyWasmHole";

  // Bounds the search for badly broken text. Afterwards whole declarations are dropped.
  private const int MaxParses = 300;

  private static readonly HashSet<string> DeclarationKeywords = [
    "module", "import", "export", "class", "trait", "datatype", "codatatype", "newtype", "type", "iterator",
    "const", "method", "constructor", "function", "predicate", "copredicate", "lemma", "colemma", "greatest",
    "least", "twostate", "ghost", "static", "opaque", "abstract", "replaceable", "@"
  ];

  // What may be missing after the last complete token, simplest first. #
  // stands for whatever closes the open parentheses and brackets, % for the
  // braces that are open at that point.
  private static readonly string[] LineEndings = [
    "#;", " " + Hole + "#;", "();", "#", " " + Hole + "#", "#}", " " + Hole + "#}", "#;}", "}}", "# {}", " " + Hole + "# {}", "()",
    " := " + Hole + "#;", ": int#", " :: " + Hole + "#;", " :: " + Hole + "#",
    " then " + Hole + " else " + Hole + "#", " else " + Hole + "#", " else " + Hole + "#;", " => " + Hole + "#",
    ">#", " " + Hole + ">#", "|#;", "|#", "| == " + Hole + "#;", "| == " + Hole + "#", "\"#;", "\"#", "%", "#;%",
    " " + Hole + "#;%", " " + Hole + "#%", "# {}%", " " + Hole + "# {}%"
  ];

  // Over whitespace in the middle of a line only short text fits.
  private static readonly string[] Gaps = ["h", "h#", "#", ";", "h;"];

  private int parses;

  /// <summary>Returns text that parses with every line at its place, or null when nothing could be kept.</summary>
  public string? Recover(string text) {
    parses = 0;
    var error = Parse(text);
    while (error != null) {
      if (parses >= MaxParses || Repair(text, error) is not { } next) {
        return GiveUpDeclaration(text, error);
      }
      (text, error) = next;
    }
    return string.IsNullOrWhiteSpace(text) ? null : text;
  }

  private SourcePosition? Parse(string text) {
    parses++;
    return firstSyntaxError(text);
  }

  /// <summary>
  /// Tries edits around the first error, from completing the code to dropping
  /// the declaration. An edit counts when the next error is on a later line.
  /// </summary>
  private (string Text, SourcePosition? Error)? Repair(string text, SourcePosition error) {
    var source = new SourceText(text);
    var next = source.TokenAt(error);
    foreach (var stage in new[] { Insertions(source, next), LineRemovals(source, next), OrphanRemovals(source, next),
               DeclarationRemovals(source, next) }) {
      (string Text, SourcePosition? Error)? best = null;
      foreach (var candidate in stage.Distinct()) {
        if (candidate == text) {
          continue;
        }
        var result = Parse(candidate);
        if (result == null) {
          return (candidate, null);
        }
        if (result.Line > error.Line && (best?.Error == null || result.Line > best.Value.Error.Line)) {
          best = (candidate, result);
        }
        if (parses >= MaxParses) {
          break;
        }
      }
      if (best != null) {
        return best;
      }
    }
    return null;
  }

  /// <summary>Drops the declaration with the error, or else everything from there on.</summary>
  private string? GiveUpDeclaration(string text, SourcePosition error) {
    var source = new SourceText(text);
    var next = source.TokenAt(error);
    return DeclarationRemovals(source, next).Concat(TailRemovals(source, next))
      .FirstOrDefault(candidate => !string.IsNullOrWhiteSpace(candidate) && Parse(candidate) == null);
  }

  private static IEnumerable<string> Insertions(SourceText source, int next) {
    // The parser may notice the problem one or two lines late: after "x.",
    // the first name on the next line is still accepted as a member.
    var points = new List<int>();
    // Some errors are reported at the start of the incomplete line instead of after it.
    var last = next;
    while (last + 1 < source.Tokens.Count && source.Tokens[last + 1].Line == source.Tokens[next].Line) {
      last++;
    }
    for (var index = Math.Min(last, source.Tokens.Count - 1); index >= 0 && points.Count < 3; index--) {
      var isLineEnd = index + 1 == source.Tokens.Count || source.Tokens[index + 1].Line > source.Tokens[index].Line;
      if (isLineEnd) {
        points.Add(index);
      } else if (index == next - 1 || index < next && source.Tokens[index + 1].Text == "{") {
        var gap = source.Tokens[index + 1].Start - source.Tokens[index].End;
        foreach (var form in Gaps) {
          var addition = form.Replace("#", source.Closers(index));
          if (addition.Length > 0 && addition.Length <= gap) {
            yield return source.Overwrite(source.Tokens[index].End, addition);
          }
        }
      }
    }
    foreach (var index in points.OrderBy(index => index >= next)) {
      var closers = source.Closers(index);
      var braces = new string('}', source.Depth(index));
      foreach (var form in LineEndings) {
        var addition = form.Replace("#", closers).Replace("%", braces);
        if (addition.Length > 0) {
          yield return source.Text.Insert(source.Tokens[index].End, addition);
        }
      }
    }
  }

  private static IEnumerable<string> LineRemovals(SourceText source, int next) {
    if (next < source.Tokens.Count) {
      yield return source.Blank(source.Tokens[next].Start, source.Tokens[next].End);
    }
    // A brace too many is only noticed by the code after it.
    for (var index = Math.Min(next, source.Tokens.Count) - 1; index >= Math.Max(0, next - 40); index--) {
      var token = source.Tokens[index];
      if (token.Text == "}" && source.FirstToken(token.Line) == token) {
        yield return source.Blank(token.Start, token.End);
      }
    }
    var errorLine = next < source.Tokens.Count ? source.Tokens[next].Line : source.LineCount;
    var previousLine = next > 0 ? source.Tokens[next - 1].Line : errorLine;
    yield return source.BlankLines(previousLine, previousLine);
    yield return source.BlankLines(errorLine, errorLine);
    yield return source.BlankLines(previousLine, errorLine);
  }

  /// <summary>Drops the rest of a declaration whose beginning is missing.</summary>
  private static IEnumerable<string> OrphanRemovals(SourceText source, int next) {
    if (next >= source.Tokens.Count || source.FirstToken(source.Tokens[next].Line) is not { } first) {
      yield break;
    }
    var end = first.Line;
    while (end < source.LineCount && source.FirstToken(end + 1) is var following &&
           (following == null || following.Column >= first.Column && !DeclarationKeywords.Contains(following.Text))) {
      end++;
    }
    yield return source.Blank(source.LineStart(first.Line), source.LineEnd(end));
    if (end < source.LineCount) {
      yield return source.Blank(source.LineStart(first.Line), source.LineEnd(end + 1));
    }
  }

  /// <summary>Keeps only what comes before the problem.</summary>
  private static IEnumerable<string> TailRemovals(SourceText source, int next) {
    var last = Math.Min(next, source.Tokens.Count) - 1;
    var starts = source.Tokens.Take(last + 1).Reverse()
      .Where(token => source.FirstToken(token.Line) == token && DeclarationKeywords.Contains(token.Text));
    foreach (var start in starts.Take(20)) {
      var kept = source.Tokens.TakeWhile(token => token.Start < start.Start).ToArray();
      if (kept.Length > 0) {
        yield return source.Blank(start.Start, source.Text.Length)
          .Insert(kept[^1].End, new string('}', source.Depth(kept.Length - 1)));
      }
    }
  }

  private static IEnumerable<string> DeclarationRemovals(SourceText source, int next) {
    var line = next > 0 ? source.Tokens[next - 1].Line : 1;
    var indent = int.MaxValue;
    for (; line >= 1; line--) {
      if (source.FirstToken(line) is not { } first || first.Column >= indent ||
          !DeclarationKeywords.Contains(first.Text)) {
        continue;
      }
      indent = first.Column;
      var end = line;
      while (end < source.LineCount) {
        if (source.FirstToken(end + 1) is { } following && (following.Column < indent ||
            following.Column == indent && DeclarationKeywords.Contains(following.Text))) {
          break;
        }
        end++;
      }
      yield return source.Blank(source.LineStart(line), source.LineEnd(end));
    }
  }

  private sealed record SourceToken(string Text, int Start, int Line, int Column) {
    public int End => Start + Text.Length;
  }

  /// <summary>Just enough lexing to skip comments and literals and to match brackets.</summary>
  private sealed class SourceText {
    private readonly List<int> lineStarts = [0];

    public string Text { get; }
    public List<SourceToken> Tokens { get; } = [];
    public int LineCount => lineStarts.Count;

    public SourceText(string text) {
      Text = text;
      for (var index = 0; index < text.Length; index++) {
        if (text[index] == '\n') {
          lineStarts.Add(index + 1);
        }
      }
      foreach (var (start, end, isCode) in SourceScanner.Scan(text)) {
        if (isCode) {
          var line = lineStarts.BinarySearch(start);
          line = line < 0 ? ~line : line + 1;
          Tokens.Add(new SourceToken(text[start..end], start, line, start - lineStarts[line - 1] + 1));
        }
      }
    }

    public int Offset(SourcePosition position) {
      return position.Line > LineCount
        ? Text.Length
        : Math.Min(Text.Length, lineStarts[position.Line - 1] + position.Column - 1);
    }

    /// <summary>The index of the token at a position or the first one after it.</summary>
    public int TokenAt(SourcePosition position) {
      var offset = Offset(position);
      var index = Tokens.FindIndex(token => token.End > offset);
      return index < 0 ? Tokens.Count : index;
    }

    public int LineStart(int line) => lineStarts[line - 1];

    public int LineEnd(int line) => line < LineCount ? lineStarts[line] - 1 : Text.Length;

    public SourceToken? FirstToken(int line) => Tokens.Find(token => token.Line == line);

    /// <summary>Closes the parentheses and brackets opened since the enclosing brace.</summary>
    public string Closers(int last) {
      var open = new Stack<char>();
      for (var index = 0; index <= last; index++) {
        switch (Tokens[index].Text) {
          case "(" or "[" or "{":
            open.Push(Tokens[index].Text[0]);
            break;
          case ")" or "]":
            if (open.TryPeek(out var top) && top != '{') {
              open.Pop();
            }
            break;
          case "}":
            while (open.TryPop(out var closed) && closed != '{') {
            }
            break;
        }
      }
      return string.Concat(open.TakeWhile(bracket => bracket != '{').Select(bracket => bracket == '(' ? ')' : ']'));
    }

    /// <summary>The number of braces still open after a token.</summary>
    public int Depth(int last) {
      var depth = 0;
      foreach (var token in Tokens.Take(last + 1)) {
        depth = token.Text switch { "{" => depth + 1, "}" => Math.Max(0, depth - 1), _ => depth };
      }
      return depth;
    }

    public string Overwrite(int start, string addition) {
      return Text[..start] + addition + Text[(start + addition.Length)..];
    }

    public string Blank(int start, int end) {
      var builder = new StringBuilder(Text);
      for (var index = start; index < end; index++) {
        if (builder[index] is not ('\n' or '\r')) {
          builder[index] = ' ';
        }
      }
      return builder.ToString();
    }

    /// <summary>Drops the code of some lines but keeps braces whose partner is on another line.</summary>
    public string BlankLines(int from, int to) {
      if (from < 1 || from > LineCount) {
        return Text;
      }
      to = Math.Min(to, LineCount);
      var open = new Stack<int>();
      var kept = new List<int>();
      foreach (var token in Tokens.Where(token => token.Line >= from && token.Line <= to)) {
        if (token.Text == "{") {
          open.Push(token.Start);
        } else if (token.Text == "}" && !open.TryPop(out _)) {
          kept.Add(token.Start);
        }
      }
      var builder = new StringBuilder(Blank(LineStart(from), LineEnd(to)));
      foreach (var brace in kept.Concat(open)) {
        builder[brace] = Text[brace];
      }
      return builder.ToString();
    }
  }
}

public static class SourceScanner {
  /// <summary>Splits text into tokens, comments and literals. Whitespace is skipped; only tokens and literals are code.</summary>
  public static IEnumerable<(int Start, int End, bool IsCode)> Scan(string text) {
    var index = 0;
    while (index < text.Length) {
      var start = index;
      var current = text[index];
      if (char.IsWhiteSpace(current)) {
        index++;
        continue;
      }
      if (string.CompareOrdinal(text, index, "//", 0, 2) == 0) {
        while (index < text.Length && text[index] != '\n') {
          index++;
        }
        yield return (start, index, false);
      } else if (string.CompareOrdinal(text, index, "/*", 0, 2) == 0) {
        var depth = 0;
        do {
          if (string.CompareOrdinal(text, index, "/*", 0, 2) == 0) {
            depth++;
            index += 2;
          } else if (string.CompareOrdinal(text, index, "*/", 0, 2) == 0) {
            depth--;
            index += 2;
          } else {
            index++;
          }
        } while (depth > 0 && index < text.Length);
        index = Math.Min(index, text.Length);
        yield return (start, index, false);
      } else if (IsNamePart(current)) {
        while (index < text.Length && (IsNamePart(text[index]) || text[index] is '\'' or '?')) {
          index++;
        }
        yield return (start, index, true);
      } else if (current == '"' || string.CompareOrdinal(text, index, "@\"", 0, 2) == 0) {
        index = EndOfString(text, index);
        yield return (start, index, true);
      } else if (current == '\'' && EndOfCharacter(text, index) is { } end) {
        index = end;
        yield return (start, index, true);
      } else {
        index++;
        yield return (start, index, true);
      }
    }
  }

  public static bool IsNamePart(char value) => char.IsLetterOrDigit(value) || value == '_';

  private static int EndOfString(string text, int index) {
    var verbatim = text[index] == '@';
    index += verbatim ? 2 : 1;
    while (index < text.Length) {
      if (text[index] == '"') {
        if (!verbatim || index + 1 >= text.Length || text[index + 1] != '"') {
          return index + 1;
        }
        index++;
      } else if (!verbatim && text[index] is '\n' or '\r') {
        return index;
      } else if (!verbatim && text[index] == '\\') {
        index++;
      }
      index++;
    }
    return text.Length;
  }

  private static int? EndOfCharacter(string text, int index) {
    var end = text.IndexOf('\'', index + 1 < text.Length && text[index + 1] == '\\' ? Math.Min(index + 3, text.Length) : index + 1);
    return end > index + 1 && end - index <= 12 && !text[index..end].Contains('\n') ? end + 1 : null;
  }
}
