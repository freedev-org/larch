import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const service = require('../plugins/vscode/language-service.cjs')

function createProject() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'larch-vscode-test-'))
    return {
        root,
        write(relative, source) {
            const target = path.join(root, relative)
            fs.mkdirSync(path.dirname(target), { recursive: true })
            fs.writeFileSync(target, source, 'utf8')
            return target
        },
        cleanup() {
            fs.rmSync(root, { recursive: true, force: true })
        },
    }
}

test('tokenizer recognizes Larch declarations, operators, punctuation and multiline strings', () => {
    const tokens = service.tokenizeLarch('comp CPU { trait `multi\nline \\` string` req powered or secure }')
    assert.deepEqual(tokens.slice(0, 5).map(({ kind, value }) => [kind, value]), [
        ['keyword', 'comp'],
        ['identifier', 'CPU'],
        ['punctuation', '{'],
        ['keyword', 'trait'],
        ['string', '`multi\nline \\` string`'],
    ])
    assert.ok(tokens.some(({ kind, value }) => kind === 'operator' && value === 'or'))
})

test('extension tokenizer ignores # comments but preserves hashes inside multiline strings', () => {
    const tokens = service.tokenizeLarch([
        '# comp Fake {}',
        'comp CPU {} # use missing.Component',
        'doc `first line # string content',
        '# still part of the multiline string` # actual comment',
        'type ComputeNode {}',
    ].join('\n'))

    assert.ok(tokens.some(({ kind, value }) => kind === 'identifier' && value === 'CPU'))
    assert.ok(tokens.some(({ kind, value }) => kind === 'identifier' && value === 'ComputeNode'))
    assert.ok(!tokens.some(({ value }) => value === 'Fake' || value === 'missing' || value === 'Component'))
    assert.ok(tokens.some(({ kind, value }) => kind === 'string'
        && value === '`first line # string content\n# still part of the multiline string`'))
    assert.equal(tokens.find(({ value }) => value === 'ComputeNode').line, 4)
})

test('TextMate grammar highlights # comments after strings and language config enables comment continuation', () => {
    const grammarPath = new URL('../plugins/vscode/syntaxes/larch.tmLanguage.json', import.meta.url)
    const grammar = JSON.parse(fs.readFileSync(grammarPath, 'utf8'))
    const stringPatternIndex = grammar.patterns.findIndex((item) => item.include === '#strings')
    const commentPatternIndex = grammar.patterns.findIndex((item) => item.include === '#comments')

    assert.ok(stringPatternIndex >= 0)
    assert.ok(commentPatternIndex > stringPatternIndex,
        'strings must be tokenized before comments so # inside strings is not highlighted as a comment')
    assert.equal(grammar.repository.comments.name, 'comment.line.number-sign.larch')
    assert.equal(grammar.repository.comments.match, '#.*$')

    const extension = require('../plugins/vscode/extension.cjs')
    const configuration = extension.createLanguageConfiguration()
    assert.equal(configuration.comments.lineComment, '#')
    assert.deepEqual(configuration.brackets, [['{', '}']])
    assert.ok(configuration.autoClosingPairs.some((pair) => pair.open === '`' && pair.close === '`'))

    const manifest = JSON.parse(fs.readFileSync(new URL('../plugins/vscode/package.json', import.meta.url), 'utf8'))
    assert.equal(manifest.contributes.languages[0].configuration, undefined,
        'the language configuration is registered after activation instead of being loaded from JSON at startup')
})

test('indexes explicit imports and provides their module file and imported component definitions', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', [
            'import platform.compute',
            'comp System { use platform.compute.Processor }',
        ].join('\n'))
        const imported = project.write('platform/compute.larch', [
            'doc comp Processor `A compute engine.`',
            'comp Processor {}',
        ].join('\n'))

        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })
        assert.ok(index.modules.has('platform.compute'))
        const importToken = index.mainModule.imports[0]
        const importDefinition = service.findDefinition(index, entry, importToken.start)
        assert.equal(importDefinition.filePath, imported)
        assert.equal(importDefinition.kind, 'import')

        const use = index.mainModule.uses[0]
        const useDefinition = service.findDefinition(index, entry, use.start)
        assert.equal(useDefinition.filePath, imported)
        assert.equal(useDefinition.line, 1)
        assert.equal(useDefinition.kind, 'use')
    } finally {
        project.cleanup()
    }
})

test('qualified use loads its module implicitly and indexes its components for completion', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', 'comp Host { use devices.storage.DiskController }')
        const imported = project.write('devices/storage.larch', 'comp DiskController {} comp FlashArray {}')
        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })

        assert.ok(index.modules.has('devices.storage'))
        assert.ok(index.components.some((component) => component.filePath === imported && component.name === 'DiskController'))
        assert.equal(index.mainModule.imports.length, 0)
        assert.equal(index.mainModule.uses[0].target.filePath, imported)
    } finally {
        project.cleanup()
    }
})

test('indexes explicitly and implicitly targeted doc declarations for hover', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', [
            'doc comp Processor `Explicit component documentation.`',
            'comp Processor {',
            '  doc `A cache coherence protocol.`',
            '  trait Coherent',
            '}',
        ].join('\n'))
        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })
        const component = index.components.find((item) => item.name === 'Processor')
        const trait = index.traits.find((item) => item.name === 'Coherent')

        const componentHover = service.findHoverDocumentation(index, entry, component.start)
        assert.equal(componentHover.content, 'Explicit component documentation.')
        const traitHover = service.findHoverDocumentation(index, entry, trait.start)
        assert.equal(traitHover.content, 'A cache coherence protocol.')
    } finally {
        project.cleanup()
    }
})

test('uses explicit doc declarations as completion symbols for traits, types and components', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', [
            'doc trait coherent-cache `A cache-coherence capability.`',
            'doc type compute-node `A compute node architecture type.`',
            'doc comp MemoryFabric `A fabric connecting memory controllers.`',
        ].join('\n'))
        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })
        const suggestions = service.completionSuggestions(index, 'general', '')

        assert.ok(suggestions.some((item) => item.kind === 'trait' && item.label === 'coherent-cache'
            && item.documentation === 'A cache-coherence capability.'))
        assert.ok(suggestions.some((item) => item.kind === 'type' && item.label === 'compute-node'
            && item.documentation === 'A compute node architecture type.'))
        assert.ok(suggestions.some((item) => item.kind === 'component' && item.label === 'MemoryFabric'
            && item.documentation === 'A fabric connecting memory controllers.'))

        const useSuggestions = service.completionSuggestions(index, 'use', '')
        assert.ok(useSuggestions.some((item) => item.kind === 'component' && item.label === 'MemoryFabric'))
    } finally {
        project.cleanup()
    }
})

test('includes doc-only symbols from explicitly and implicitly imported modules in completion', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', [
            'import architecture.compute',
            'comp Host { use architecture.memory.MemoryFabric }',
        ].join('\n'))
        project.write('architecture/compute.larch', 'doc type ComputeNode `A compute node.`')
        project.write('architecture/memory.larch', [
            'doc trait coherent `Cache-coherent memory.`',
            'doc comp MemoryFabric `A memory interconnect.`',
        ].join('\n'))

        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })
        const discovered = service.discoverModules([project.root])
        const general = service.completionSuggestions(index, 'general', '')
        const use = service.completionSuggestions(index, 'use', 'architecture.memory.Mem', discovered)

        assert.ok(general.some((item) => item.kind === 'type' && item.label === 'ComputeNode'))
        assert.ok(general.some((item) => item.kind === 'trait' && item.label === 'coherent'))
        assert.ok(use.some((item) => item.label === 'MemoryFabric' && item.insertText === 'MemoryFabric'))
        assert.equal(index.mainModule.uses[0].target.name, 'MemoryFabric')
    } finally {
        project.cleanup()
    }
})

test('goes to the type declaration when clicking a component type annotation', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', [
            'type ComputeNode {}',
            'comp CPU: ComputeNode {}',
        ].join('\n'))
        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })
        const offset = fs.readFileSync(entry, 'utf8').indexOf('ComputeNode', 'comp CPU:'.length)
        const definition = service.findDefinition(index, entry, offset)

        assert.equal(definition.filePath, entry)
        assert.equal(definition.line, 0)
        assert.equal(definition.kind, 'type')
    } finally {
        project.cleanup()
    }
})

test('goes to the doc declaration for documented traits', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', [
            'doc trait cache-coherent `A cache coherence protocol.`',
            'comp CPU { req cache-coherent }',
        ].join('\n'))
        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })
        const source = fs.readFileSync(entry, 'utf8')
        const useOffset = source.indexOf('cache-coherent', source.indexOf('comp CPU'))
        const definition = service.findDefinition(index, entry, useOffset)

        assert.equal(definition.filePath, entry)
        assert.equal(definition.line, 0)
        assert.equal(definition.kind, 'trait-documentation')
    } finally {
        project.cleanup()
    }
})

test('shows hover documentation for symbols introduced only by doc declarations', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', 'doc trait coherent `A cache coherence feature.`')
        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })
        const offset = fs.readFileSync(entry, 'utf8').indexOf('coherent')
        const hover = service.findHoverDocumentation(index, entry, offset)

        assert.equal(hover.type, 'trait')
        assert.equal(hover.name, 'coherent')
        assert.equal(hover.content, 'A cache coherence feature.')
    } finally {
        project.cleanup()
    }
})

test('assigns logical operators a dedicated syntax scope distinct from identifiers', () => {
    const grammarPath = new URL('../plugins/vscode/syntaxes/larch.tmLanguage.json', import.meta.url)
    const grammar = JSON.parse(fs.readFileSync(grammarPath, 'utf8'))
    const operatorScope = grammar.repository.operators.name
    const identifierScope = grammar.repository.identifiers.name

    assert.match(operatorScope, /^keyword\.operator\./)
    assert.notEqual(operatorScope, identifierScope)
    assert.equal(grammar.repository.operators.match, '\\b(and|or)\\b')
})

test('resolves local use to the nested component declaration line', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', [
            'comp Platform {',
            '  comp MemoryController {}',
            '  comp CPU { use MemoryController }',
            '}',
        ].join('\n'))
        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })
        const use = index.mainModule.uses[0]
        const definition = service.findDefinition(index, entry, use.start)
        assert.equal(definition.filePath, entry)
        assert.equal(definition.line, 1)
    } finally {
        project.cleanup()
    }
})

test('module discovery maps nested .larch files to dotted module names', () => {
    const project = createProject()
    try {
        project.write('stdlib/memory/controllers.larch', 'comp X {}')
        const found = service.discoverModules([project.root])
        assert.equal(found.get('stdlib.memory.controllers'), path.join(project.root, 'stdlib/memory/controllers.larch'))
    } finally {
        project.cleanup()
    }
})


test('offers components from explicitly and implicitly imported modules to use completion', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', [
            'import hardware.cpu',
            'comp Host { use hardware.storage.DiskController }',
        ].join('\n'))
        project.write('hardware/cpu.larch', 'comp Core {}')
        project.write('hardware/storage.larch', 'comp DiskController {} comp NVMeArray {}')
        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })
        const discovered = service.discoverModules([project.root])
        const suggestions = service.completionSuggestions(index, 'use', '', discovered)
            .map((suggestion) => suggestion.label)

        assert.ok(suggestions.includes('Core') === false)
        assert.ok(suggestions.includes('hardware.cpu.Core'))
        assert.ok(suggestions.includes('hardware.storage.DiskController'))
        assert.ok(suggestions.includes('hardware.storage.NVMeArray'))
    } finally {
        project.cleanup()
    }
})

test('completes the final component segment without duplicating a dotted module prefix', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', 'comp Host { use hardware.storage.Disk }')
        project.write('hardware/storage.larch', 'comp DiskController {}')
        const index = service.buildProjectIndex({
            entryFile: entry,
            workspaceRoot: project.root,
            entryModuleName: '<main>',
        })
        const suggestions = service.completionSuggestions(index, 'use', 'hardware.storage.Disk')
        assert.ok(suggestions.some((item) => item.label === 'DiskController'
            && item.insertText === 'DiskController' && item.replaceStartOffset === 'hardware.storage.Disk'.lastIndexOf('.') + 1))
    } finally {
        project.cleanup()
    }
})

test('prioritizes documentation in the current module when imported modules reuse a name', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', [
            'import other.parts',
            'doc comp Processor `The local processor.`',
            'comp Processor {}',
        ].join('\n'))
        project.write('other/parts.larch', [
            'doc comp Processor `A different processor.`',
            'comp Processor {}',
        ].join('\n'))
        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })
        const local = index.mainModule.components[0]
        assert.equal(service.findHoverDocumentation(index, entry, local.start).content, 'The local processor.')
    } finally {
        project.cleanup()
    }
})

test('preserves CRLF newlines inside multiline documentation strings', () => {
    const project = createProject()
    try {
        const entry = project.write('main.larch', 'doc comp Processor `line one\r\nline two`\r\ncomp Processor {}')
        const index = service.buildProjectIndex({ entryFile: entry, workspaceRoot: project.root })
        assert.equal(index.documentations[0].content, 'line one\r\nline two')
    } finally {
        project.cleanup()
    }
})

test('registers completion, hover, type/trait definitions and whole-path import/use links', async () => {
    const Module = require('node:module')
    const project = createProject()
    const originalLoad = Module._load
    const registrations = {}
    const disposable = { dispose() {} }
    const vscode = {
        CompletionItemKind: { Module: 1, Class: 2, Struct: 3, Interface: 4, Keyword: 5, Operator: 6 },
        CompletionItem: class { constructor(label, kind) { this.label = label; this.kind = kind } },
        MarkdownString: class { appendMarkdown(value) { this.value = (this.value || '') + value } },
        Hover: class { constructor(contents) { this.contents = contents } },
        Location: class { constructor(uri, range) { this.uri = uri; this.range = range } },
        Uri: {
            file(fsPath) { return { fsPath } },
            parse(uri) { return { uri } },
        },
        Position: class { constructor(line, character) { this.line = line; this.character = character } },
        Range: class { constructor(...args) { this.args = args } },
        DocumentLink: class { constructor(range, target) { this.range = range; this.target = target } },
        commands: {
            registerCommand(name, handler) {
                registrations.commands ||= new Map()
                registrations.commands.set(name, handler)
                return disposable
            },
        },
        window: {
            createOutputChannel(name) {
                registrations.outputChannelName = name
                return { appendLine(message) { registrations.outputMessages ||= []; registrations.outputMessages.push(message) }, dispose() {} }
            },
            showTextDocument(uri, options) {
                registrations.opened = { uri, options }
                return Promise.resolve()
            },
        },
        workspace: {
            getWorkspaceFolder() { return { uri: { fsPath: project.root } } },
            getConfiguration() { return { get(_key, fallback) { return fallback } } },
            onDidChangeTextDocument() { return disposable },
            onDidSaveTextDocument() { return disposable },
            onDidChangeConfiguration() { return disposable },
        },
        languages: {
            setLanguageConfiguration(languageId, configuration) {
                registrations.languageConfiguration = { languageId, configuration }
                return disposable
            },
            registerCompletionItemProvider(_selector, provider) { registrations.completion = provider; return disposable },
            registerHoverProvider(_selector, provider) { registrations.hover = provider; return disposable },
            registerDefinitionProvider(_selector, provider) { registrations.definition = provider; return disposable },
            registerDocumentLinkProvider(_selector, provider) { registrations.links = provider; return disposable },
        },
    }

    try {
        const entry = project.write('main.larch', [
            'import lib.parts',
            'doc trait cache-coherent `A cache coherence protocol.`',
            'type ComputeNode {}',
            'comp Host: ComputeNode { req cache-coherent use lib.parts.CPU }',
        ].join('\n'))
        const imported = project.write('lib/parts.larch', [
            'doc comp CPU `A compute unit.`',
            'comp CPU {}',
        ].join('\n'))
        const source = fs.readFileSync(entry, 'utf8')

        Module._load = function (request, parent, isMain) {
            if (request === 'vscode') return vscode
            return originalLoad.call(this, request, parent, isMain)
        }

        const extension = require('../plugins/vscode/extension.cjs')
        extension.activate({ subscriptions: [] })
        assert.equal(registrations.outputChannelName, 'Larch')
        assert.equal(registrations.languageConfiguration.languageId, 'larch')
        assert.equal(registrations.languageConfiguration.configuration.comments.lineComment, '#')

        function documentFor(text, version = 1) {
            return {
                uri: { fsPath: entry },
                version,
                languageId: 'larch',
                getText() { return text },
                lineAt(line) { return { text: text.split('\n')[line] || '' } },
                offsetAt(position) {
                    return text.split('\n').slice(0, position.line).reduce((total, line) => total + line.length + 1, 0)
                        + position.character
                },
                positionAt(offset) {
                    const lines = text.slice(0, offset).split('\n')
                    return { line: lines.length - 1, character: lines.at(-1).length }
                },
            }
        }

        const document = documentFor(source)
        const useStart = source.indexOf('lib.parts.CPU', source.indexOf('use'))
        const definition = registrations.definition.provideDefinition(document, document.positionAt(useStart + 11))
        const hover = registrations.hover.provideHover(document, document.positionAt(useStart + 11))
        const typeOffset = source.indexOf('ComputeNode', source.indexOf('comp Host:'))
        const typeDefinition = registrations.definition.provideDefinition(document, document.positionAt(typeOffset + 1))
        const traitOffset = source.indexOf('cache-coherent', source.indexOf('comp Host:'))
        const traitDefinition = registrations.definition.provideDefinition(document, document.positionAt(traitOffset + 1))
        const links = registrations.links.provideDocumentLinks(document)

        assert.equal(definition, null, 'use path must not produce individual word-definition targets')
        assert.match(hover.contents.value, /A compute unit\./)
        assert.equal(typeDefinition.uri.fsPath, entry)
        assert.equal(typeDefinition.range.line, 2)
        assert.equal(traitDefinition.uri.fsPath, entry)
        assert.equal(traitDefinition.range.line, 1)
        assert.equal(links.length, 2)
        const importLink = links.find((link) => link.target.fsPath === imported)
        const useLink = links.find((link) => link.target.uri?.startsWith('command:larch.openLocation?'))
        assert.ok(importLink)
        assert.ok(useLink)
        assert.equal(useLink.range.args[0].line, 3)
        const useLineStart = source.lastIndexOf('\n', useStart) + 1
        assert.equal(useLink.range.args[0].character, useStart - useLineStart)
        assert.equal(useLink.range.args[1].character - useLink.range.args[0].character, 'lib.parts.CPU'.length)

        const useCommandArgs = JSON.parse(decodeURIComponent(useLink.target.uri.split('?')[1]))
        assert.deepEqual(useCommandArgs, [imported, 1, 5])
        await registrations.commands.get('larch.openLocation')(...useCommandArgs)
        assert.equal(registrations.opened.uri.fsPath, imported)
        assert.equal(registrations.opened.options.selection.args[0].line, 1)

        const completionText = `${source}\ncomp Next { use lib.parts.`
        const completionDocument = documentFor(completionText, 2)
        const completionPosition = { line: 4, character: 'comp Next { use lib.parts.'.length }
        const completions = registrations.completion.provideCompletionItems(completionDocument, completionPosition)
        assert.ok(completions.some((item) => item.label === 'CPU'))

        // A language configuration registration failure must not abort the rest
        // of extension activation or propagate as an unhandled activation error.
        const originalSetLanguageConfiguration = vscode.languages.setLanguageConfiguration
        vscode.languages.setLanguageConfiguration = () => { throw new Error('simulated configuration failure') }
        assert.doesNotThrow(() => extension.activate({ subscriptions: [] }))
        assert.ok(registrations.outputMessages.some((message) => message.includes('simulated configuration failure')))
        vscode.languages.setLanguageConfiguration = originalSetLanguageConfiguration
    } finally {
        Module._load = originalLoad
        project.cleanup()
    }
})

test('repository launch config tests the local extension without using plugins/vscode as workspace', () => {
    const launchPath = new URL('../.vscode/launch.json', import.meta.url)
    const launch = JSON.parse(fs.readFileSync(launchPath, 'utf8'))
    const config = launch.configurations.find((item) => item.name === 'Larch: Extension Development Host')

    assert.ok(config, 'expected a repository-level Larch extension launch configuration')
    assert.equal(config.type, 'extensionHost')
    assert.equal(config.request, 'launch')
    assert.equal(config.runtimeExecutable, '${execPath}')
    assert.ok(config.args.includes('--profile-temp'))
    assert.ok(config.args.includes('--disable-extensions'))
    assert.ok(config.args.includes('--extensionDevelopmentPath=${workspaceFolder}/plugins/vscode'))
    assert.equal(config.args.at(-1), '${workspaceFolder}')
})
