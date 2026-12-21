using System.Text.Json;
using Microsoft.Dafny;
using Microsoft.Extensions.FileSystemGlobbing.Abstractions;
using Microsoft.Extensions.Logging.Abstractions;

namespace DafnyBrowser;

/// <summary>
/// The source of one request together with the files it can include. Names are
/// paths relative to a virtual root, so nothing is ever read from a disk.
/// </summary>
internal sealed class SourceFiles : IFileSystem {
  private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
  private const string DefaultName = "input.dfy";

  private readonly Dictionary<Uri, string> names = [];
  private readonly Dictionary<Uri, string> texts = [];
  private Func<string, string>? repair;

  public Uri Root { get; }
  public string Source => texts[Root];

  /// <param name="project">Null for a single file, or {"file": name of the source, "files": {name: text}}.</param>
  public SourceFiles(string source, string? project) {
    var parsed = project == null ? null : JsonSerializer.Deserialize<ProjectFiles>(project, JsonOptions);
    foreach (var (name, text) in parsed?.Files ?? []) {
      Add(name, text);
    }
    Root = Add(parsed?.File ?? DefaultName, source);
  }

  private SourceFiles(SourceFiles original, string source, Func<string, string> repair) {
    names = original.names;
    texts = new Dictionary<Uri, string>(original.texts) { [original.Root] = source };
    Root = original.Root;
    this.repair = repair;
  }

  private Uri Add(string name, string text) {
    // Includes are resolved to the same kind of URI by the parser.
    var uri = new Uri(Path.GetFullPath("/" + name));
    names[uri] = name;
    texts[uri] = text;
    return uri;
  }

  /// <summary>
  /// The same files with another source. The other files go through repair when
  /// they are read, and missing files count as empty.
  /// </summary>
  public SourceFiles Repaired(string source, Func<string, string> repair) => new(this, source, repair);

  public bool Contains(Uri? uri) => uri != null && names.ContainsKey(uri);

  /// <summary>The name of another file of the project; null for the source itself and for unknown locations.</summary>
  public string? OtherName(Uri? uri) => uri != null && uri != Root && names.TryGetValue(uri, out var name) ? name : null;

  public bool Exists(Uri path) => repair != null || texts.ContainsKey(path);

  public FileSnapshot ReadFile(Uri uri) {
    var text = texts.GetValueOrDefault(uri) ?? "";
    return new FileSnapshot(new StringReader(repair == null || uri == Root ? text : repair(text)), null);
  }

  public DirectoryInfoBase GetDirectoryInfoBase(string root) => throw new NotSupportedException();

  public async Task<Microsoft.Dafny.Program> Parse(ErrorReporter reporter) {
    var file = DafnyFile.HandleDafnyFile(this, reporter, reporter.Options, Root, Token.NoToken)!;
    var parser = new ProgramParser(NullLogger<ProgramParser>.Instance, this);
    return (await parser.ParseFiles(names[Root], [file], reporter, CancellationToken.None)).Program;
  }

  private sealed record ProjectFiles(string? File, Dictionary<string, string>? Files);
}
