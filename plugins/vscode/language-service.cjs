'use strict'

const fs = require('node:fs')
const path = require('node:path')

const KEYWORDS = new Set(['doc', 'comp', 'use', 'type', 'when', 'req', 'import', 'trait'])
const OPERATORS = new Set(['and', 'or'])
const IDENTIFIER = /^[\p{L}\p{N}_-]+$/u

function tokenizeLarch(source) {
    const tokens = []
    let offset = 0
    let line = 0
    let column = 0

    function consume() {
        const character = String.fromCodePoint(source.codePointAt(offset))
        offset += character.length
        let consumedCharacter = character
        if (character === '\r') {
            if (source[offset] === '\n') {
                offset++
                consumedCharacter = '\r\n'
            }
            line++
            column = 0
        } else if (character === '\n') {
            line++
            column = 0
        } else {
            column++
        }
        return consumedCharacter
    }

    function add(kind, value, start, tokenLine, tokenColumn) {
        tokens.push({
            kind,
            value,
            start,
            end: offset,
            line: tokenLine,
            column: tokenColumn,
        })
    }

    while (offset < source.length) {
        const character = String.fromCodePoint(source.codePointAt(offset))
        if (/\s/u.test(character)) {
            consume()
            continue
        }

        const start = offset
        const tokenLine = line
        const tokenColumn = column

        if (character === '`') {
            let value = consume()
            let closed = false
            while (offset < source.length) {
                const current = consume()
                value += current
                if (current === '\\' && source[offset] === '`') {
                    value += consume()
                    continue
                }
                if (current === '`') {
                    closed = true
                    break
                }
            }
            add(closed ? 'string' : 'unterminated-string', value, start, tokenLine, tokenColumn)
            continue
        }

        // Match the compiler lexer: comments are discarded, end before the
        // line break, and never start inside a backtick string.
        if (character === '#') {
            while (offset < source.length && source[offset] !== '\n' && source[offset] !== '\r') {
                consume()
            }
            continue
        }

        if (IDENTIFIER.test(character)) {
            let value = ''
            while (offset < source.length) {
                const current = String.fromCodePoint(source.codePointAt(offset))
                if (!IDENTIFIER.test(current)) break
                value += consume()
            }
            const kind = KEYWORDS.has(value) ? 'keyword' : OPERATORS.has(value) ? 'operator' : 'identifier'
            add(kind, value, start, tokenLine, tokenColumn)
            continue
        }

        if ('{}:.'.includes(character)) {
            add('punctuation', consume(), start, tokenLine, tokenColumn)
            continue
        }

        add('unknown', consume(), start, tokenLine, tokenColumn)
    }

    return tokens
}

function decodeString(value) {
    return value.startsWith('`') && value.endsWith('`')
        ? value.slice(1, -1).replaceAll('\\`', '`')
        : value
}

function parseLarchModule(source, filePath, moduleName) {
    const tokens = tokenizeLarch(source)
    const result = {
        name: moduleName,
        filePath,
        source,
        tokens,
        imports: [],
        uses: [],
        components: [],
        types: [],
        traits: [],
        documentations: [],
    }

    let position = 0
    let nextSymbolId = 1

    const peek = (offset = 0) => tokens[position + offset] || null
    const match = (value) => peek()?.value === value
    const consume = () => tokens[position++] || null

    function readDottedIdentifier() {
        const first = peek()
        if (!first || first.kind !== 'identifier') return null
        const parts = [consume()]
        while (match('.')) {
            consume()
            const next = peek()
            if (!next || next.kind !== 'identifier') break
            parts.push(consume())
        }
        return {
            parts: parts.map((token) => token.value),
            first: parts[0],
            last: parts[parts.length - 1],
            start: parts[0].start,
            end: parts[parts.length - 1].end,
        }
    }

    function addDocumentation(type, name, content, token, docToken = token) {
        result.documentations.push({
            type,
            name,
            content,
            token,
            docToken,
            filePath,
            moduleName,
        })
    }

    function readDocumentation() {
        const docToken = consume()
        const target = peek()
        if (target?.kind === 'keyword' && ['comp', 'trait', 'type'].includes(target.value)
            && peek(1)?.kind === 'identifier' && peek(2)?.kind === 'string') {
            consume()
            const nameToken = consume()
            const contentToken = consume()
            addDocumentation(target.value, nameToken.value, decodeString(contentToken.value), nameToken, docToken)
            return null
        }

        if (target?.kind === 'string') {
            consume()
            return { content: decodeString(target.value), token: docToken }
        }

        return null
    }

    function readBlockOpen() {
        if (match('{')) {
            consume()
            return true
        }
        return false
    }

    function skipBalancedBlock() {
        if (!readBlockOpen()) return
        let depth = 1
        while (position < tokens.length && depth > 0) {
            const token = consume()
            if (token.value === '{') depth++
            else if (token.value === '}') depth--
        }
    }

    function parseWhen() {
        consume() // when
        while (position < tokens.length && !match('{') && !match('}')) consume()
        if (!readBlockOpen()) return
        let depth = 1
        while (position < tokens.length && depth > 0) {
            const token = consume()
            if (token.value === '{') depth++
            else if (token.value === '}') depth--
        }
    }

    function addComponent(nameToken, typeToken, parent, pendingDoc) {
        const qualifiedName = parent
            ? `${parent.qualifiedName}.${nameToken.value}`
            : moduleName === '<main>' ? nameToken.value : `${moduleName}.${nameToken.value}`
        const component = {
            id: nextSymbolId++,
            kind: 'comp',
            name: nameToken.value,
            qualifiedName,
            moduleName,
            filePath,
            line: nameToken.line,
            column: nameToken.column,
            start: nameToken.start,
            end: nameToken.end,
            token: nameToken,
            parent,
            type: typeToken?.value || null,
            typeToken,
            documentation: null,
        }
        if (pendingDoc) {
            component.documentation = pendingDoc.content
            addDocumentation('comp', component.name, pendingDoc.content, nameToken, pendingDoc.token)
        }
        result.components.push(component)
        return component
    }

    function parseComponent(parent, pendingDoc) {
        consume() // comp
        const nameToken = peek()?.kind === 'identifier' ? consume() : null
        if (!nameToken) return
        let typeToken = null
        if (match(':')) {
            consume()
            if (peek()?.kind === 'identifier') typeToken = consume()
        }
        const component = addComponent(nameToken, typeToken, parent, pendingDoc)
        if (readBlockOpen()) parseSequence('component', component, null, true)
    }

    function parseType(pendingDoc) {
        consume() // type
        const nameToken = peek()?.kind === 'identifier' ? consume() : null
        if (!nameToken) return
        const qualifiedName = moduleName === '<main>' ? nameToken.value : `${moduleName}.${nameToken.value}`
        const type = {
            id: nextSymbolId++,
            kind: 'type',
            name: nameToken.value,
            qualifiedName,
            moduleName,
            filePath,
            line: nameToken.line,
            column: nameToken.column,
            start: nameToken.start,
            end: nameToken.end,
            token: nameToken,
            documentation: pendingDoc?.content || null,
        }
        result.types.push(type)
        if (pendingDoc) addDocumentation('type', type.name, pendingDoc.content, nameToken, pendingDoc.token)
        if (readBlockOpen()) parseSequence('type', null, type, true)
    }

    function parseSequence(scope, parentComponent, parentType, hasClosingBrace) {
        let pendingDoc = null
        while (position < tokens.length) {
            if (match('}')) {
                if (hasClosingBrace) consume()
                return
            }

            const token = peek()
            if (token.kind === 'keyword' && token.value === 'doc') {
                pendingDoc = readDocumentation()
                continue
            }

            if (token.kind === 'keyword' && token.value === 'import' && scope === 'module') {
                const keyword = consume()
                const modulePath = readDottedIdentifier()
                if (modulePath) {
                    result.imports.push({
                        moduleName: modulePath.parts.join('.'),
                        start: modulePath.start,
                        end: modulePath.end,
                        token: keyword,
                    })
                }
                pendingDoc = null
                continue
            }

            if (token.kind === 'keyword' && token.value === 'type' && scope === 'module') {
                parseType(pendingDoc)
                pendingDoc = null
                continue
            }

            if (token.kind === 'keyword' && token.value === 'comp' && (scope === 'module' || scope === 'component')) {
                parseComponent(parentComponent, pendingDoc)
                pendingDoc = null
                continue
            }

            if (token.kind === 'keyword' && token.value === 'trait' && scope === 'component') {
                consume()
                const nameToken = peek()?.kind === 'identifier' ? consume() : null
                if (nameToken) {
                    const trait = {
                        id: nextSymbolId++,
                        kind: 'trait',
                        name: nameToken.value,
                        moduleName,
                        filePath,
                        line: nameToken.line,
                        column: nameToken.column,
                        start: nameToken.start,
                        end: nameToken.end,
                        token: nameToken,
                        parent: parentComponent,
                    }
                    result.traits.push(trait)
                    if (pendingDoc) {
                        addDocumentation('trait', trait.name, pendingDoc.content, nameToken, pendingDoc.token)
                        trait.documentation = pendingDoc.content
                    }
                }
                pendingDoc = null
                continue
            }

            if (token.kind === 'keyword' && token.value === 'use' && scope === 'component') {
                const keyword = consume()
                const usePath = readDottedIdentifier()
                if (usePath) {
                    result.uses.push({
                        name: usePath.parts[usePath.parts.length - 1],
                        moduleName: usePath.parts.length > 1 ? usePath.parts.slice(0, -1).join('.') : null,
                        parts: usePath.parts,
                        start: usePath.start,
                        end: usePath.end,
                        nameStart: usePath.last.start,
                        nameEnd: usePath.last.end,
                        line: keyword.line,
                        column: keyword.column,
                        token: keyword,
                        parent: parentComponent,
                        module: null,
                        target: null,
                    })
                }
                pendingDoc = null
                continue
            }

            if (token.kind === 'keyword' && token.value === 'when'
                && (scope === 'component' || scope === 'type')) {
                parseWhen()
                pendingDoc = null
                continue
            }

            // Requirements and all remaining declaration-like tokens do not
            // contribute editor symbols. Consume one token to retain parser
            // recovery on incomplete code while the user is typing.
            consume()
            pendingDoc = null
            if (scope === 'module' && token.value === '{') {
                // Avoid getting trapped if the source is syntactically incomplete.
                skipBalancedBlock()
            }
        }
    }

    parseSequence('module', null, null, false)

    const symbolCollections = {
        comp: result.components,
        type: result.types,
        trait: result.traits,
    }

    for (const documentation of result.documentations) {
        const collection = symbolCollections[documentation.type]
        if (!collection) continue

        // A doc declaration is also a useful symbol declaration for editor
        // tooling. Keep the real declaration when one exists, otherwise add
        // a documentation-backed symbol so completion and navigation still
        // work for documented architectural concepts.
        let symbol = collection.find((entry) => entry.name === documentation.name)
        if (!symbol) {
            const token = documentation.token
            symbol = {
                id: nextSymbolId++,
                kind: documentation.type,
                name: documentation.name,
                qualifiedName: moduleName === '<main>'
                    ? documentation.name
                    : `${moduleName}.${documentation.name}`,
                moduleName,
                filePath,
                line: token.line,
                column: token.column,
                start: token.start,
                end: token.end,
                token,
                parent: null,
                documentedOnly: true,
            }
            collection.push(symbol)
        }

        symbol.documentation = documentation.content
        symbol.documentationRecord = documentation
    }

    return result
}

function normalizeIncludePaths(workspaceRoot, includePaths) {
    return (includePaths || []).map((entry) => path.resolve(workspaceRoot, entry))
}

function resolveModulePath(moduleName, fromFile, workspaceRoot, includePaths = []) {
    const relative = path.join(...moduleName.split('.').filter(Boolean).slice(0, -1), `${moduleName.split('.').filter(Boolean).at(-1)}.larch`)
    const roots = [workspaceRoot, path.dirname(fromFile), ...includePaths]
    for (const root of [...new Set(roots)]) {
        const candidate = path.resolve(root, relative)
        try {
            if (fs.statSync(candidate).isFile()) return candidate
        } catch {
            // Try the next configured search root.
        }
    }
    return null
}

function buildProjectIndex(options) {
    const entryFile = path.resolve(options.entryFile)
    const workspaceRoot = path.resolve(options.workspaceRoot || path.dirname(entryFile))
    const includePaths = normalizeIncludePaths(workspaceRoot, options.includePaths)
    const modules = new Map()
    const modulesByFile = new Map()
    const pendingUses = []

    function loadModule(filePath, moduleName, sourceOverride) {
        const absolutePath = path.resolve(filePath)
        if (modulesByFile.has(absolutePath)) return modulesByFile.get(absolutePath)

        let source
        try {
            source = sourceOverride !== undefined ? sourceOverride : fs.readFileSync(absolutePath, 'utf8')
        } catch {
            return null
        }

        const info = parseLarchModule(source, absolutePath, moduleName)
        modules.set(moduleName, info)
        modulesByFile.set(absolutePath, info)

        for (const imported of info.imports) {
            imported.filePath = resolveModulePath(imported.moduleName, absolutePath, workspaceRoot, includePaths)
            if (imported.filePath) {
                imported.module = loadModule(imported.filePath, imported.moduleName)
            }
        }

        for (const use of info.uses) {
            if (use.moduleName) {
                use.filePath = resolveModulePath(use.moduleName, absolutePath, workspaceRoot, includePaths)
                if (use.filePath) {
                    use.module = loadModule(use.filePath, use.moduleName)
                }
            }
            pendingUses.push(use)
        }

        return info
    }

    const mainModule = loadModule(entryFile, options.entryModuleName || '<main>', options.entryText)

    function allComponents() {
        return [...modules.values()].flatMap((module) => module.components)
    }

    for (const use of pendingUses) {
        if (use.moduleName && use.module) {
            const exact = use.module.components.find((component) => !component.parent && component.name === use.name)
            const candidates = use.module.components.filter((component) => component.name === use.name)
            use.target = exact || (candidates.length === 1 ? candidates[0] : null)
            continue
        }

        let parent = use.parent
        while (parent) {
            if (parent.name === use.name) {
                use.target = parent
                break
            }
            const nested = parent.moduleName === '<main>'
                ? `${parent.qualifiedName}.${use.name}`
                : `${parent.qualifiedName}.${use.name}`
            use.target = modules.get(parent.moduleName)?.components.find((component) => component.qualifiedName === nested) || null
            if (use.target) break
            parent = parent.parent
        }

        if (!use.target) {
            const localModule = modules.get(use.token.file === entryFile ? '<main>' : use.parent?.moduleName || '<main>')
                || [...modules.values()].find((module) => module.filePath === use.token.file)
            const localCandidates = (localModule?.components || []).filter((component) => !component.parent && component.name === use.name)
            if (localCandidates.length === 1) use.target = localCandidates[0]
        }

        if (!use.target) {
            const candidates = allComponents().filter((component) => component.name === use.name)
            if (candidates.length === 1) use.target = candidates[0]
        }
    }

    return {
        entryFile,
        workspaceRoot,
        includePaths,
        modules,
        modulesByFile,
        mainModule,
        components: allComponents(),
        types: [...modules.values()].flatMap((module) => module.types),
        traits: [...modules.values()].flatMap((module) => module.traits),
        documentations: [...modules.values()].flatMap((module) => module.documentations),
        uses: [...modules.values()].flatMap((module) => module.uses),
    }
}

function discoverModules(roots) {
    const found = new Map()
    const ignored = new Set(['.git', '.vscode', 'node_modules', 'dist', 'out', 'coverage'])

    function walk(root, directory) {
        let entries
        try {
            entries = fs.readdirSync(directory, { withFileTypes: true })
        } catch {
            return
        }
        for (const entry of entries) {
            if (entry.isDirectory()) {
                if (!ignored.has(entry.name) && !entry.name.startsWith('.')) {
                    walk(root, path.join(directory, entry.name))
                }
                continue
            }
            if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.larch')) continue
            const filePath = path.join(directory, entry.name)
            const relative = path.relative(root, filePath).replace(/\\/g, '/')
            const moduleName = relative.replace(/\.larch$/i, '').replace(/\//g, '.')
            found.set(moduleName, filePath)
        }
    }

    for (const root of [...new Set(roots.map((entry) => path.resolve(entry)))]) walk(root, root)
    return found
}

function findTokenAt(info, offset) {
    if (!info) return null
    return info.tokens.find((token) => token.start <= offset && offset < token.end) || null
}

function findDocumentation(index, name, preferredModuleName = '<main>', kind = null) {
    const documents = index.documentations.filter((doc) => doc.name === name && (!kind || doc.type === kind))
    const preferredFile = index.modules.get(preferredModuleName)?.filePath
    const local = documents.find((doc) => doc.filePath === preferredFile)
    if (local) return local

    // A same-named declaration in an unrelated imported module must not
    // shadow the identifier under the cursor. Fall back only when unique.
    return documents.length === 1 ? documents[0] : null
}

function resolveUseAt(index, filePath, offset) {
    const absolute = path.resolve(filePath)
    const module = index.modulesByFile.get(absolute)
    if (!module) return null
    return module.uses.find((use) => use.start <= offset && offset <= use.end) || null
}

function resolveImportAt(index, filePath, offset) {
    const module = index.modulesByFile.get(path.resolve(filePath))
    if (!module) return null
    return module.imports.find((item) => item.start <= offset && offset <= item.end) || null
}

function getModuleNameForFile(index, filePath) {
    return index.modulesByFile.get(path.resolve(filePath))?.name || '<main>'
}

function getSymbolDefinition(index, collection, name, preferredModuleName, options = {}) {
    let candidates = collection.filter((symbol) => symbol.name === name)
    if (!candidates.length) return null

    const local = candidates.filter((symbol) => symbol.moduleName === preferredModuleName)
    if (local.length) candidates = local
    else if (candidates.length > 1) return null

    if (options.preferDeclared) {
        const declared = candidates.filter((symbol) => !symbol.documentedOnly)
        if (declared.length) candidates = declared
    }

    return candidates.length === 1 ? candidates[0] : null
}

function locationFromToken(filePath, token) {
    if (!token) return null
    return {
        filePath,
        line: token.line,
        column: token.column,
    }
}

function findDefinition(index, filePath, offset) {
    const imported = resolveImportAt(index, filePath, offset)
    if (imported?.filePath) return { filePath: imported.filePath, line: 0, column: 0, kind: 'import' }

    const use = resolveUseAt(index, filePath, offset)
    if (use?.target) {
        return {
            filePath: use.target.filePath,
            line: use.target.line,
            column: use.target.column,
            kind: 'use',
        }
    }

    const module = index.modulesByFile.get(path.resolve(filePath))
    const tokenIndex = module?.tokens.findIndex((token) => token.start <= offset && offset < token.end) ?? -1
    const token = tokenIndex >= 0 ? module.tokens[tokenIndex] : null
    if (!token || token.kind !== 'identifier') return null

    const previous = module.tokens[tokenIndex - 1]
    const preferredModuleName = getModuleNameForFile(index, filePath)
    let symbolKind = null

    if (previous?.value === 'type' || previous?.value === ':') symbolKind = 'type'
    else if (previous?.value === 'trait' || previous?.value === 'req'
        || previous?.value === 'when' || previous?.kind === 'operator') symbolKind = 'trait'
    else if (previous?.value === 'comp') symbolKind = 'comp'

    if (!symbolKind) return null

    if (symbolKind === 'trait') {
        // A trait's documentation is its most useful navigation target: traits
        // may be introduced to the architecture through `doc trait Name`.
        const documentation = findDocumentation(index, token.value, preferredModuleName, 'trait')
        if (documentation) {
            const location = locationFromToken(documentation.filePath, documentation.docToken || documentation.token)
            if (location) return { ...location, kind: 'trait-documentation' }
        }
    }

    const collection = symbolKind === 'type' ? index.types
        : symbolKind === 'trait' ? index.traits
            : index.components
    const symbol = getSymbolDefinition(index, collection, token.value, preferredModuleName, {
        preferDeclared: symbolKind === 'type',
    })
    if (symbol) {
        return {
            filePath: symbol.filePath,
            line: symbol.line,
            column: symbol.column,
            kind: symbolKind,
        }
    }

    const documentation = findDocumentation(index, token.value, preferredModuleName, symbolKind)
    if (documentation) {
        const location = locationFromToken(documentation.filePath, documentation.token)
        if (location) return { ...location, kind: `${symbolKind}-documentation` }
    }

    return null
}

function findHoverDocumentation(index, filePath, offset) {
    const module = index.modulesByFile.get(path.resolve(filePath))
    const tokenIndex = module?.tokens.findIndex((token) => token.start <= offset && offset < token.end) ?? -1
    const token = tokenIndex >= 0 ? module.tokens[tokenIndex] : null
    if (!token || token.kind !== 'identifier') return null

    const use = resolveUseAt(index, filePath, offset)
    if (use?.target && use.nameStart <= offset && offset < use.nameEnd) {
        const documentation = use.target.documentation
            ? { content: use.target.documentation }
            : findDocumentation(index, use.target.name, use.target.moduleName, 'comp')
        if (documentation) return { type: 'comp', name: use.target.name, content: documentation.content }
    }

    const previous = module.tokens[tokenIndex - 1]
    let kind = null
    if (previous?.value === 'comp') kind = 'comp'
    else if (previous?.value === 'type' || previous?.value === ':') kind = 'type'
    else if (previous?.value === 'trait' || previous?.value === 'req'
        || previous?.value === 'when' || previous?.kind === 'operator') kind = 'trait'

    const preferredModuleName = getModuleNameForFile(index, filePath)
    const documentation = findDocumentation(index, token.value, preferredModuleName, kind)
    if (!documentation) return null
    return { type: documentation.type, name: documentation.name, content: documentation.content }
}

function completionSuggestions(index, mode, prefix, discoveredModules = new Map()) {
    const suggestions = []
    const add = (label, kind, detail, documentation, replaceStartOffset = null, insertText = label) => {
        suggestions.push({ label, kind, detail, documentation, replaceStartOffset, insertText })
    }

    if (mode === 'import') {
        for (const moduleName of discoveredModules.keys()) {
            if (moduleName.startsWith(prefix)) add(moduleName, 'module', 'Larch module')
        }
        return suggestions
    }

    if (mode === 'use') {
        const lastDot = prefix.lastIndexOf('.')
        if (lastDot >= 0) {
            const moduleName = prefix.slice(0, lastDot)
            const module = index.modules.get(moduleName)
            if (module) {
                for (const component of module.components) {
                    add(component.name, 'component', `Component in ${moduleName}`, component.documentation,
                        lastDot + 1, component.name)
                }
            }
            for (const moduleNameCandidate of discoveredModules.keys()) {
                if (`${moduleNameCandidate}.`.startsWith(prefix)) {
                    add(`${moduleNameCandidate}.`, 'module', 'Larch module')
                }
            }
        } else {
            for (const component of index.components) {
                if (component.moduleName === '<main>') {
                    add(component.name, 'component', 'Component in current module', component.documentation)
                } else {
                    add(`${component.moduleName}.${component.name}`, 'component',
                        `Component in ${component.moduleName}`, component.documentation)
                }
            }
            for (const moduleName of discoveredModules.keys()) {
                add(`${moduleName}.`, 'module', 'Larch module')
            }
        }
        return suggestions
    }

    for (const keyword of KEYWORDS) add(keyword, 'keyword', 'Larch keyword')
    for (const operator of OPERATORS) add(operator, 'operator', 'Logical operator')
    for (const component of index.components) {
        const label = component.moduleName === '<main>' ? component.name : `${component.moduleName}.${component.name}`
        add(label, 'component', 'Architectural component', component.documentation)
    }
    for (const type of index.types) {
        // Component type annotations accept a simple identifier, not a dotted path.
        add(type.name, 'type', `Architecture type in ${type.moduleName}`, type.documentation)
    }
    for (const trait of index.traits) {
        add(trait.name, 'trait', `Trait of ${trait.parent?.name || 'component'}`, trait.documentation)
    }
    return suggestions
}

module.exports = {
    tokenizeLarch,
    parseLarchModule,
    resolveModulePath,
    buildProjectIndex,
    discoverModules,
    findTokenAt,
    findDefinition,
    findHoverDocumentation,
    resolveImportAt,
    resolveUseAt,
    completionSuggestions,
}
