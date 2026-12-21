using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using Microsoft.Dafny;
using Type = Microsoft.Dafny.Type;

namespace DafnyBrowser;

public static partial class BrowserApi {
  // Lists the names that can be written at a position: the members after a dot,
  // otherwise everything in scope. The source is usually incomplete there, so a
  // placeholder takes the place of the name before the source is repaired.
  // sections has the same meaning as for Symbols.
  [JSExport]
  public static async Task<string> Completions(string source, string? project, int line, int column,
    string sections) {
    await PipelineLock.WaitAsync();
    try {
      return JsonSerializer.Serialize(new CompletionResult("completed",
        await CollectCompletions(new SourceFiles(source, project), line, column, sections), []), JsonOptions);
    } catch (Exception exception) {
      return JsonSerializer.Serialize(new CompletionResult("exception", [],
        [new BrowserDiagnostic("error", "runtime", exception.ToString(), null, null)]), JsonOptions);
    } finally {
      PipelineLock.Release();
    }
  }

  private static async Task<IReadOnlyList<CompletionItem>> CollectCompletions(SourceFiles files, int line, int column,
    string sections) {
    var source = files.Source;
    var lines = source.Split('\n');
    if (line < 1 || line > lines.Length || column < 1 || column > lines[line - 1].Length + 1) {
      throw new ArgumentOutOfRangeException(nameof(column), "The position is outside the source.");
    }
    var text = lines[line - 1];
    var start = column - 1;
    while (start > 0 && IsNameCharacter(text[start - 1])) {
      start--;
    }
    var end = column - 1;
    while (end < text.Length && IsNameCharacter(text[end])) {
      end++;
    }
    var offset = lines.Take(line - 1).Sum(previous => previous.Length + 1) + start;
    var afterDot = false;
    foreach (var (tokenStart, tokenEnd, isCode) in SourceScanner.Scan(source)) {
      if (tokenStart >= offset) {
        break;
      }
      // Nothing to complete in comments, literals and numbers.
      if (tokenEnd > offset || !isCode && tokenEnd == offset) {
        return [];
      }
      if (isCode) {
        afterDot = tokenEnd - tokenStart == 1 && source[tokenStart] == '.' &&
                   !(tokenStart > 0 && source[tokenStart - 1] == '.');
      }
    }
    if (start < text.Length && start < column - 1 && char.IsDigit(text[start])) {
      return [];
    }

    lines[line - 1] = text[..start] + SourceRecovery.Hole + text[end..];
    var completed = Recover(string.Join('\n', lines), sections);
    if (completed == null) {
      return [];
    }
    var (options, reporter, _) = CreatePipeline();
    Type.ResetScopes();
    var program = await files.Repaired(completed, RepairIncluded).Parse(reporter);
    if (reporter.HasErrors) {
      return [];
    }
    var resolver = new ProgramResolver(program);
    await resolver.Resolve(CancellationToken.None);
    // Members are filtered by hand below. The scopes of the last module would hide others.
    Type.ResetScopes();
    var finder = new CompletionFinder(program, resolver, options, files.Root, new SourcePosition(line, start + 1));
    return afterDot ? finder.Members() : finder.Names();
  }

  private static bool IsNameCharacter(char value) => SourceScanner.IsNamePart(value) || value is '\'' or '?';
}

/// <summary>Reads the names available at one position from a program that may only be partly resolved.</summary>
internal sealed class CompletionFinder(Microsoft.Dafny.Program program, ProgramResolver resolver,
  DafnyOptions options, Uri file, SourcePosition position) {
  private static readonly string[] BuiltInTypes = [
    "int", "nat", "real", "bool", "char", "string", "ORDINAL", "object", "array", "seq", "set", "iset", "multiset",
    "map", "imap"
  ];

  private static readonly string[] Keywords = [
    "abstract", "allocated", "as", "assert", "assume", "break", "by", "calc", "case", "class", "codatatype", "const",
    "constructor", "continue", "datatype", "decreases", "else", "ensures", "exists", "expect", "export", "extends",
    "false", "for", "forall", "fresh", "function", "ghost", "if", "import", "in", "invariant", "is", "iterator",
    "label", "lemma", "match", "method", "modifies", "module", "modify", "new", "newtype", "null", "old", "opaque",
    "opened", "predicate", "print", "provides", "reads", "refines", "requires", "return", "returns", "reveal",
    "reveals", "static", "then", "this", "trait", "true", "twostate", "type", "unchanged", "var", "while",
    "witness", "yield", "yields"
  ];

  private readonly Dictionary<string, CompletionItem> items = [];

  public IReadOnlyList<CompletionItem> Members() {
    // Search backwards from the smallest enclosing node: resolution can leave several copies.
    foreach (var expression in SyntaxTree.Descendants(program.DefaultModuleDef).OfType<ExprDotName>()) {
      if (expression.SuffixName != SourceRecovery.Hole) {
        continue;
      }
      AddMembersOf(expression.Lhs);
      if (items.Count > 0) {
        break;
      }
    }
    return items.Values.ToArray();
  }

  public IReadOnlyList<CompletionItem> Names() {
    var module = EnclosingModule();
    var enclosing = Enclosing(module);
    // The nearest declaration of a name wins, so go from the inside out.
    foreach (var node in Enumerable.Reverse(enclosing)) {
      foreach (var variable in VariablesOf(node).Reverse()) {
        Add(variable.Name, "variable", variable);
      }
      if (node is MethodOrFunction { TypeArgs: { } memberTypes }) {
        AddTypeParameters(memberTypes);
      }
      if (node is TopLevelDecl declaration) {
        AddTypeParameters(declaration.TypeArgs);
        if (declaration is TopLevelDeclWithMembers type and not DefaultClassDecl) {
          foreach (var member in ClassMembers(type)) {
            AddMember(member);
          }
        }
      }
    }
    AddModuleContents(module);
    foreach (var name in BuiltInTypes) {
      items.TryAdd(name, new CompletionItem(name, "type", null));
    }
    foreach (var name in Keywords) {
      items.TryAdd(name, new CompletionItem(name, "keyword", null));
    }
    return items.Values.ToArray();
  }

  private void AddMembersOf(Expression target) {
    var resolved = target.WasResolved() ? target.Resolved : null;
    if (resolved == null || resolved.PreType is PreTypePlaceholder) {
      // The target is a module or a type. Dafny keeps its node for that internal, but it is a reference.
      // Names in types and imports are resolved separately, so look the path up there.
      var declaration = resolved is IHasReferences reference
        ? reference.GetReferences().Select(found => found.Referred).OfType<TopLevelDecl>().FirstOrDefault()
        : FindDeclaration(target);
      if (declaration is ModuleDecl module) {
        AddSignature(module.AccessibleSignature(false));
      } else if (declaration != null) {
        AddStaticMembers(declaration);
      }
      return;
    }
    var type = target.Type?.NormalizeExpand();
    if (type is null or TypeProxy) {
      return;
    }
    var builtIn = program.SystemModuleManager.SystemModule.SourceDecls.OfType<ValuetypeDecl>()
      .FirstOrDefault(candidate => candidate.IsThisType(type));
    var owner = builtIn ?? (type as UserDefinedType)?.AsTopLevelTypeWithMembersBypassInternalSynonym;
    if (owner == null) {
      return;
    }
    foreach (var member in ClassMembers(owner)) {
      if (!member.IsStatic) {
        AddMember(member);
      }
    }
  }

  private void AddStaticMembers(TopLevelDecl declaration) {
    // Expands type synonyms.
    var type = UserDefinedType.FromTopLevelDecl(declaration.Origin, declaration).NormalizeExpand();
    var owner = (type as UserDefinedType)?.AsTopLevelTypeWithMembersBypassInternalSynonym
                ?? declaration as TopLevelDeclWithMembers;
    if (owner is DatatypeDecl datatype) {
      foreach (var constructor in datatype.Ctors) {
        Add(constructor.Name, "constructor", constructor);
      }
    }
    if (owner != null) {
      foreach (var member in ClassMembers(owner)) {
        if (member.IsStatic) {
          AddMember(member);
        }
      }
    }
  }

  private TopLevelDecl? FindDeclaration(Expression path) {
    var (name, scope) = path switch {
      NameSegment segment => (segment.Name, SignatureOf(EnclosingModule())),
      ExprDotName { Lhs: var parent } suffix =>
        (suffix.SuffixName, (FindDeclaration(parent) as ModuleDecl)?.AccessibleSignature(false)),
      _ => (null, null)
    };
    return name != null && scope != null && scope.TopLevels.TryGetValue(name, out var found) ? found : null;
  }

  private void AddModuleContents(ModuleDefinition module) {
    var signature = SignatureOf(module);
    if (signature != null) {
      AddSignature(signature);
    }
    // Modules that failed to resolve have no complete signature.
    foreach (var declaration in module.TopLevelDecls) {
      if (declaration is DefaultClassDecl defaults) {
        foreach (var member in defaults.Members) {
          AddMember(member);
        }
      } else {
        AddDeclaration(declaration);
      }
    }
    for (var outer = module.EnclosingModule; outer != null; outer = outer.EnclosingModule) {
      foreach (var sibling in outer.TopLevelDecls.OfType<LiteralModuleDecl>()) {
        AddDeclaration(sibling);
      }
    }
  }

  private ModuleSignature? SignatureOf(ModuleDefinition module) {
    if (program.ModuleSigs != null && program.ModuleSigs.TryGetValue(module, out var signature)) {
      return signature;
    }
    return null;
  }

  private void AddSignature(ModuleSignature signature) {
    foreach (var declaration in signature.TopLevels.Values) {
      AddDeclaration(declaration);
    }
    foreach (var (constructor, ambiguous) in signature.Ctors.Values) {
      if (!ambiguous) {
        Add(constructor.Name, "constructor", constructor);
      }
    }
    foreach (var member in signature.StaticMembers.Values) {
      AddMember(member);
    }
  }

  private void AddDeclaration(TopLevelDecl declaration) {
    if (declaration is DefaultClassDecl or AmbiguousTopLevelDecl or ModuleExportDecl) {
      return;
    }
    Add(declaration.Name, declaration is ModuleDecl ? "module" : "type", declaration);
  }

  private void AddMember(MemberDecl member) {
    var kind = member switch {
      Function => "function",
      Method => "method",
      Field => "field",
      _ => null
    };
    if (kind != null) {
      Add(member.Name, kind, member);
    }
  }

  private void AddTypeParameters(IEnumerable<TypeParameter> parameters) {
    foreach (var parameter in parameters) {
      Add(parameter.Name, "type", null);
    }
  }

  private void Add(string? name, string kind, object? declaration) {
    // Generated names contain characters that cannot be written, or start with an underscore.
    if (name == null || name.Length == 0 || name.Contains(SourceRecovery.Hole) || name[0] == '_' ||
        name.Any(character => !SourceScanner.IsNamePart(character) && character is not ('\'' or '?')) ||
        items.ContainsKey(name)) {
      return;
    }
    string? description = null;
    try {
      description = (declaration as ISymbol)?.GetDescription(options)?.Replace(SourceRecovery.Hole, "_");
    } catch {
      // Declarations that did not resolve may not be printable; the name is still useful.
    }
    items[name] = new CompletionItem(name, kind, description);
  }

  private IEnumerable<MemberDecl> ClassMembers(TopLevelDeclWithMembers type) {
    return resolver.GetClassMembers(type) is { } members ? members.Values : type.Members.Concat(type.InheritedMembers);
  }

  /// <summary>The variables a node declares that are visible at the position.</summary>
  private IEnumerable<IVariable> VariablesOf(INode node) {
    switch (node) {
      case MethodOrConstructor method:
        return method.Ins.Concat(method.Outs);
      case Function function:
        return function.Result == null ? function.Ins : function.Ins.Append(function.Result);
      case DatatypeCtor constructor:
        return constructor.Formals;
      case LambdaExpr lambda:
        return lambda.BoundVars;
      case ComprehensionExpr comprehension:
        return comprehension.BoundVars;
      case ForallStmt forall:
        return forall.BoundVars;
      case ForLoopStmt loop:
        return [loop.LoopIndex];
      case LetExpr let when let.Body != null && IsBefore(StartOf(let.Body), true):
        return let.LHSs.SelectMany(pattern => pattern.Vars);
      case NestedMatchCase match:
        return PatternVariables(match.Pat);
      default:
        // Statements before the position, at the same level.
        return node.Children.Where(child => IsBefore(EndOf(child))).SelectMany(child => child switch {
          VarDeclStmt declaration => declaration.Locals.Cast<IVariable>(),
          VarDeclPattern pattern => pattern.LHS.Vars,
          _ => []
        });
    }
  }

  private static IEnumerable<IVariable> PatternVariables(ExtendedPattern pattern) {
    return pattern switch {
      IdPattern { Arguments: null, BoundVar: { } variable } => [variable],
      IdPattern { Arguments: { } arguments } => arguments.SelectMany(PatternVariables),
      DisjunctivePattern { Alternatives: { } alternatives } => alternatives.SelectMany(PatternVariables),
      _ => []
    };
  }

  /// <summary>The innermost module written around the position.</summary>
  private ModuleDefinition EnclosingModule() {
    ModuleDefinition module = program.DefaultModuleDef;
    while (module.TopLevelDecls.OfType<LiteralModuleDecl>().FirstOrDefault(Contains) is { } inner) {
      module = inner.ModuleDef;
    }
    return module;
  }

  /// <summary>The nodes around the position, outermost first.</summary>
  private List<INode> Enclosing(ModuleDefinition module) {
    var result = new List<INode>();
    var candidates = module.TopLevelDecls.SelectMany(declaration =>
      declaration is DefaultClassDecl defaults ? defaults.Members.Cast<INode>() : [declaration]);
    var visited = new HashSet<INode>(ReferenceEqualityComparer.Instance);
    while (candidates.FirstOrDefault(node => visited.Add(node) && Contains(node)) is { } next) {
      result.Add(next);
      candidates = SyntaxTree.ChildrenOf(next);
    }
    return result;
  }

  private bool Contains(INode node) {
    var start = StartOf(node);
    return node.StartToken.Uri == file && start.Line > 0 && IsBefore(start, true) && !IsBefore(EndOf(node));
  }

  private bool IsBefore(SourcePosition other, bool orEqual = false) {
    var order = (other.Line, other.Column).CompareTo((position.Line, position.Column));
    return order < 0 || orEqual && order == 0;
  }

  private static SourcePosition StartOf(INode node) => new(node.StartToken.line, node.StartToken.col);

  private static SourcePosition EndOf(INode node) =>
    new(node.EndToken.line, node.EndToken.col + node.EndToken.val.Length);
}

internal static class SyntaxTree {
  /// <summary>
  /// The children before and after resolution. After an error, a statement or
  /// expression may only have the former.
  /// </summary>
  public static IEnumerable<INode> ChildrenOf(INode node) {
    IEnumerable<INode> Read(Func<IEnumerable<INode>> children) {
      try {
        return children().Where(child => child != null).ToArray();
      } catch {
        // Some nodes cannot list their children before they are resolved.
        return [];
      }
    }

    return Read(() => node.PreResolveChildren).Concat(Read(() => node.Children));
  }

  public static IEnumerable<INode> Descendants(INode root) {
    var visited = new HashSet<INode>(ReferenceEqualityComparer.Instance);
    var pending = new Stack<INode>([root]);
    while (pending.TryPop(out var node)) {
      if (!visited.Add(node)) {
        continue;
      }
      yield return node;
      foreach (var child in ChildrenOf(node)) {
        pending.Push(child);
      }
    }
  }
}

public sealed record CompletionItem(string Name, string Kind, string? Description);

public sealed record CompletionResult(string Stage, IReadOnlyList<CompletionItem> Items,
  IReadOnlyList<BrowserDiagnostic> Diagnostics);
