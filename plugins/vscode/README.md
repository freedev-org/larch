# Larch Language Support for Visual Studio Code

VS Code language support for Larch architecture descriptions (`.larch`). The extension is dependency-free and runs its language indexer directly over the current document and referenced source files.

## Features

- TextMate syntax highlighting for Larch keywords, logical operators, identifiers, punctuation and multiline backtick strings.
- Context-aware completion for keywords, components, types, traits and module names.
- Completion sees declarations from explicitly imported modules and modules loaded implicitly through qualified `use` declarations.
- Hover documentation for identifiers documented with `doc`, supporting both explicit and implicit documentation targets.
- Clickable module paths in `import` declarations, opening the corresponding `.larch` file.
- Go to Definition (`F12` / Ctrl+Click) on a component name in `use`, opening the declaration's file and line.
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

- Click a module path in `import platform.compute` to open `platform/compute.larch`.
- Use **Go to Definition** (`F12` or Ctrl+Click) on the identifier in `use platform.compute.Processor` to open the `Processor` declaration at its source line.

## Documentation

Both forms supported by the Larch parser are indexed:

```larch
doc comp Processor `General-purpose compute unit.`

doc `A controller for storage devices.`
comp StorageController {}
```

The implicit form places the `doc` declaration immediately before the declaration it documents.
