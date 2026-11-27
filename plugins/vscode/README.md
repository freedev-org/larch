# Larch Language Support for Visual Studio Code

VS Code language support for Larch architecture descriptions (`.larch`). The extension is dependency-free and runs its language indexer directly over the current document and referenced source files.

## Features

- TextMate syntax highlighting for Larch keywords, logical operators, identifiers, punctuation, `#` line comments and multiline backtick strings.
- Bash-style `#` comments, including comments after declarations. Pressing Enter inside a comment automatically continues the comment marker on the next line using VS Code's native language-comment behavior.
- Context-aware completion for keywords, components, types, traits and module names. Explicit `doc comp`, `doc type` and `doc trait` declarations also introduce completion symbols, even when no separate declaration exists in that module.
- Completion sees declarations from explicitly imported modules and modules loaded implicitly through qualified `use` declarations.
- Hover documentation for identifiers documented with `doc`, supporting both explicit and implicit documentation targets.
- Clickable module paths in `import` declarations, opening the corresponding `.larch` file.
- A single clickable link spans the complete dotted path in `use module.submodule.Component`, opening the component's declaration at the correct file and line.
- Go to Definition (`F12` / Ctrl+Click) on type names in component type annotations.
- Go to Definition on documented trait references opens the corresponding `doc trait Name` declaration.
- Configurable module include paths.

## Test locally without opening the extension folder

The repository root contains `.vscode/launch.json`, configured to load the extension from `plugins/vscode`. You do **not** need to open the extension directory as a workspace:

1. Open the **repository root** (the directory containing `package.json`) in VS Code.
2. Open **Run and Debug** (`Ctrl+Shift+D`).
3. Select **Larch: Extension Development Host** and press **F5**.
4. A separate Extension Development Host window opens with the repository root as its workspace. Open any `.larch` file there to test the extension.

The development host uses a temporary profile (`--profile-temp`) and disables other extensions (`--disable-extensions`). This keeps third-party extensions and their logs out of the test session; it does not change your normal VS Code profile or disable the Larch extension being developed.

### Test against another project/workspace

You can also launch the local extension against a different Larch project without opening the Larch repository or extension folder as the workspace. Run this command in a terminal, replacing both paths:

```powershell
code --new-window --profile-temp --disable-extensions `
  --extensionDevelopmentPath="C:\path\to\larch\plugins\vscode" `
  "C:\path\to\your\architecture-project"
```

The first path is the local extension directory; the final path is the project you want to edit. The extension runs from the local source while the second directory remains the workspace.

To create a VSIX, install `@vscode/vsce` and run `vsce package` from this directory:

```sh
npx @vscode/vsce package
```

## Include paths

Configure `larch.includePaths` in VS Code settings. Paths may be absolute or relative to the workspace root:

```json
{
  "larch.includePaths": [
    "./stdlib",
    "../shared-larch-modules"
  ]
}
```

Resolution checks the workspace root, the importing file's directory, and configured include paths. Module names map to paths (`platform.compute.cpu` resolves to `platform/compute/cpu.larch`).

## Navigation

- Click the full module path in `import platform.compute` to open `platform/compute.larch`.
- Click the full dotted path in `use platform.compute.Processor` to open the `Processor` declaration at its source line. The path is one link, rather than separate links on `platform`, `compute` and `Processor`.
- Use **Go to Definition** (`F12` or Ctrl+Click) on a type name after `:` to open its `type` declaration.
- Use **Go to Definition** on a trait reference in `req` or `when` to open its `doc trait` declaration when one exists.

Documented symbols can also be offered by completion without a separate implementation declaration:

```larch
doc trait cache-coherent `The architecture provides cache coherence.`
doc type compute-node `A general-purpose compute node.`
doc comp MemoryFabric `Interconnect for memory controllers.`
```

## Documentation

Larch supports single-line comments beginning with `#`. The comment runs to the end of the line; `#` inside a backtick string is not a comment. The extension registers its VS Code language configuration programmatically during activation (rather than having VS Code load a separate configuration JSON from the extension manifest). Its `comments.lineComment` setting enables comment toggling and native `#` continuation when pressing Enter in a comment:

```larch
# Memory architecture for the compute node.
comp MemorySystem { # inline comment
    doc `The # character is part of this documentation string.`
}
```

Both forms supported by the Larch parser are indexed:

```larch
doc comp Processor `General-purpose compute unit.`

doc `A controller for storage devices.`
comp StorageController {}
```

The implicit form places the `doc` declaration immediately before the declaration it documents.

### Troubleshooting activation

The extension creates an output channel named **Larch**. If language configuration registration or a language provider fails, the error is written there instead of being allowed to escape as an unhandled provider exception. Open **View → Output** and select **Larch** to inspect extension diagnostics.
