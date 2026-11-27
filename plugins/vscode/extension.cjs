'use strict'

const path = require('node:path')
const service = require('./language-service.cjs')

function createLanguageConfiguration() {
    return {
        comments: {
            // The string form is supported by the VS Code language configuration API
            // and enables both Toggle Line Comment and native comment continuation.
            lineComment: '#',
        },
        brackets: [
            ['{', '}'],
        ],
        autoClosingPairs: [
            { open: '{', close: '}' },
            { open: '`', close: '`', notIn: ['string', 'comment'] },
        ],
        surroundingPairs: [
            ['{', '}'],
            ['`', '`'],
        ],
        indentationRules: {
            increaseIndentPattern: /^.*\{\s*$/,
            decreaseIndentPattern: /^\s*\}/,
        },
    }
}

function activate(context) {
    const vscode = require('vscode')
    const output = vscode.window.createOutputChannel('Larch')
    context.subscriptions.push(output)

    try {
        context.subscriptions.push(vscode.languages.setLanguageConfiguration(
            'larch',
            createLanguageConfiguration(),
        ))
    } catch (error) {
        // A language-configuration problem must not take down the extension host.
        // Keep the language providers available and leave a useful diagnostic.
        output.appendLine(`[activation] Could not register editor configuration: ${error?.stack || error}`)
    }
    let cached = null
    const discoveredCache = new Map()

    function safeProvider(name, fallback, handler) {
        return (...args) => {
            try {
                return handler(...args)
            } catch (error) {
                output.appendLine(`[${name}] ${error?.stack || error}`)
                return fallback
            }
        }
    }

    context.subscriptions.push(vscode.commands.registerCommand('larch.openLocation', async (filePath, line, column) => {
        if (typeof filePath !== 'string' || !path.isAbsolute(filePath)
            || !Number.isInteger(line) || line < 0
            || !Number.isInteger(column) || column < 0) return

        const position = new vscode.Position(line, column)
        const selection = new vscode.Range(position, position)
        await vscode.window.showTextDocument(vscode.Uri.file(filePath), { selection })
    }))

    function getIndex(document, extraModules = []) {
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri)
        const workspaceRoot = workspaceFolder?.uri.fsPath || path.dirname(document.uri.fsPath)
        const includePaths = vscode.workspace.getConfiguration('larch', document.uri).get('includePaths', [])
        const key = [document.uri.fsPath, document.version, workspaceRoot, ...includePaths, ...extraModules].join('|')

        if (cached?.key === key) return cached.index

        const index = service.buildProjectIndex({
            entryFile: document.uri.fsPath,
            entryText: document.getText(),
            workspaceRoot,
            includePaths,
        })

        for (const moduleName of extraModules) {
            if (index.modules.has(moduleName)) continue
            const filePath = service.resolveModulePath(moduleName, document.uri.fsPath, workspaceRoot,
                includePaths.map((entry) => path.resolve(workspaceRoot, entry)))
            if (!filePath) continue
            const extra = service.buildProjectIndex({
                entryFile: filePath,
                entryModuleName: moduleName,
                workspaceRoot,
                includePaths,
            })
            for (const [name, module] of extra.modules) {
                if (!index.modules.has(name)) index.modules.set(name, module)
                index.modulesByFile.set(module.filePath, module)
            }
            index.components = [...index.modules.values()].flatMap((module) => module.components)
            index.types = [...index.modules.values()].flatMap((module) => module.types)
            index.traits = [...index.modules.values()].flatMap((module) => module.traits)
            index.documentations = [...index.modules.values()].flatMap((module) => module.documentations)
            index.uses = [...index.modules.values()].flatMap((module) => module.uses)
        }

        cached = { key, index }
        return index
    }

    function getDiscoveredModules(workspaceRoot, includePaths) {
        const roots = [
            workspaceRoot,
            ...includePaths.map((entry) => path.resolve(workspaceRoot, entry)),
        ]
        const key = roots.map((entry) => path.resolve(entry)).join('|')
        if (!discoveredCache.has(key)) {
            discoveredCache.set(key, service.discoverModules(roots))
        }
        return discoveredCache.get(key)
    }

    function contextAt(document, position) {
        const line = document.lineAt(position.line).text
        const prefix = line.slice(0, position.character)
        const offset = document.offsetAt(position)
        const tokenAtCursor = service.tokenizeLarch(document.getText()).find((token) => token.start <= offset && offset < token.end)
        if (tokenAtCursor?.kind === 'string' || tokenAtCursor?.kind === 'unterminated-string') {
            return { kind: 'string', prefix: '' }
        }
        const importMatch = prefix.match(/\bimport\s+([\p{L}\p{N}_-]*(?:\.[\p{L}\p{N}_-]*)*)$/u)
        if (importMatch) return { kind: 'import', prefix: importMatch[1] }
        const useMatch = prefix.match(/\buse\s+([\p{L}\p{N}_-]*(?:\.[\p{L}\p{N}_-]*)*)$/u)
        if (useMatch) return { kind: 'use', prefix: useMatch[1] }
        return { kind: 'general', prefix: '' }
    }

    function completionProvider(document, position) {
        const cursorContext = contextAt(document, position)
        if (cursorContext.kind === 'string') return []
        let extraModules = []
        if (cursorContext.kind === 'use' && cursorContext.prefix.includes('.')) {
            const lastDot = cursorContext.prefix.lastIndexOf('.')
            const moduleName = cursorContext.prefix.slice(0, lastDot)
            if (moduleName) extraModules = [moduleName]
        }

        const index = getIndex(document, extraModules)
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri)
        const workspaceRoot = workspaceFolder?.uri.fsPath || path.dirname(document.uri.fsPath)
        const includePaths = vscode.workspace.getConfiguration('larch', document.uri).get('includePaths', [])
        const discovered = getDiscoveredModules(workspaceRoot, includePaths)
        const suggestions = service.completionSuggestions(index, cursorContext.kind, cursorContext.prefix, discovered)
        const prefixStart = position.character - cursorContext.prefix.length
        const items = []

        const kinds = {
            module: vscode.CompletionItemKind.Module,
            component: vscode.CompletionItemKind.Class,
            type: vscode.CompletionItemKind.Struct,
            trait: vscode.CompletionItemKind.Interface,
            keyword: vscode.CompletionItemKind.Keyword,
            operator: vscode.CompletionItemKind.Operator,
        }

        for (const suggestion of suggestions) {
            const item = new vscode.CompletionItem(suggestion.label, kinds[suggestion.kind])
            item.detail = suggestion.detail
            if (suggestion.documentation) item.documentation = new vscode.MarkdownString(suggestion.documentation)
            item.insertText = suggestion.insertText

            const line = position.line
            const startCharacter = suggestion.replaceStartOffset === null
                ? prefixStart
                : prefixStart + suggestion.replaceStartOffset
            if (cursorContext.kind !== 'general') {
                item.range = new vscode.Range(line, startCharacter, line, position.character)
            }
            items.push(item)
        }

        return items
    }

    const selector = { language: 'larch' }

    context.subscriptions.push(vscode.languages.registerCompletionItemProvider(
        selector,
        { provideCompletionItems: safeProvider('completion', [], completionProvider) },
        '.', ' ',
    ))

    context.subscriptions.push(vscode.languages.registerHoverProvider(selector, {
        provideHover: safeProvider('hover', null, (document, position) => {
            const index = getIndex(document)
            const offset = document.offsetAt(position)
            const documentation = service.findHoverDocumentation(index, document.uri.fsPath, offset)
            if (!documentation) return null
            const markdown = new vscode.MarkdownString()
            markdown.appendMarkdown(`**${documentation.type} ${documentation.name}**\n\n`)
            markdown.appendMarkdown(documentation.content)
            return new vscode.Hover(markdown)
        }),
    }))

    context.subscriptions.push(vscode.languages.registerDefinitionProvider(selector, {
        provideDefinition: safeProvider('definition', null, (document, position) => {
            const index = getIndex(document)
            // `use a.b.Component` is exposed as one whole-path document link
            // below. Returning a definition for each word segment here makes
            // VS Code underline a, b and Component as separate click targets.
            if (service.resolveUseAt(index, document.uri.fsPath, document.offsetAt(position))) {
                return null
            }
            const definition = service.findDefinition(index, document.uri.fsPath, document.offsetAt(position))
            if (!definition) return null
            const uri = vscode.Uri.file(definition.filePath)
            return new vscode.Location(uri, new vscode.Position(definition.line, definition.column))
        }),
    }))

    context.subscriptions.push(vscode.languages.registerDocumentLinkProvider(selector, {
        provideDocumentLinks: safeProvider('document links', [], (document) => {
            const index = getIndex(document)
            const module = index.modulesByFile.get(path.resolve(document.uri.fsPath))
            if (!module) return []
            const importLinks = module.imports.filter((item) => item.filePath).map((item) => {
                const link = new vscode.DocumentLink(
                    new vscode.Range(document.positionAt(item.start), document.positionAt(item.end)),
                    vscode.Uri.file(item.filePath),
                )
                link.tooltip = `Open Larch module ${item.moduleName}`
                return link
            })

            const useLinks = module.uses.filter((item) => item.target).map((item) => {
                const link = new vscode.DocumentLink(
                    new vscode.Range(document.positionAt(item.start), document.positionAt(item.end)),
                    vscode.Uri.parse(`command:larch.openLocation?${encodeURIComponent(JSON.stringify([
                        item.target.filePath,
                        item.target.line,
                        item.target.column,
                    ]))}`),
                )
                link.tooltip = `Open component ${item.target.qualifiedName} declaration`
                return link
            })

            return [...importLinks, ...useLinks]
        }),
    }))

    output.appendLine('Larch language support activated.')

    context.subscriptions.push(vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.languageId === 'larch') cached = null
    }))
    context.subscriptions.push(vscode.workspace.onDidSaveTextDocument((document) => {
        if (document.languageId === 'larch') cached = null
    }))
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('larch')) {
            cached = null
            discoveredCache.clear()
        }
    }))
    if (vscode.workspace.onDidCreateFiles) {
        context.subscriptions.push(vscode.workspace.onDidCreateFiles(() => discoveredCache.clear()))
    }
    if (vscode.workspace.onDidDeleteFiles) {
        context.subscriptions.push(vscode.workspace.onDidDeleteFiles(() => discoveredCache.clear()))
    }
    if (vscode.workspace.onDidRenameFiles) {
        context.subscriptions.push(vscode.workspace.onDidRenameFiles(() => discoveredCache.clear()))
    }
}

function deactivate() {}

module.exports = { activate, deactivate, createLanguageConfiguration }
