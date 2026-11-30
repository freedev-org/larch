import * as path from 'node:path'
import * as readline from 'node:readline'

import {
    Component,
    Declaration,
    DeclarationType,
    Documentation,
    DocumentationType,
    Larch,
    Token,
    TokenType,
    Type,
} from './types.js'

export interface DocModeOptions {
    color?: boolean
    input?: NodeJS.ReadableStream
    output?: NodeJS.WritableStream
}

interface DocumentationEntry {
    documentation: Documentation
    module_name: string
}

interface TraitReference {
    component: Component
    token: Token
}

interface DocumentationReference {
    token: Token
}

interface ComponentChild {
    component?: Component
    reference?: Declaration
}

const HELP_MAX_COLUMNS = 80

const ANSI = {
    reset: '\u001b[0m',
    bold: '\u001b[1m',
    dim: '\u001b[2m',
    cyan: '\u001b[36m',
    green: '\u001b[32m',
    yellow: '\u001b[33m',
    magenta: '\u001b[35m',
    red: '\u001b[31m',
}

const COMMANDS = [
    { names: ['help'], usage: 'help', description: 'Show this help and the available commands.' },
    { names: ['list-traits', 'lt'], usage: 'list-traits | lt', description: 'List all declared traits.' },
    { names: ['list-components', 'lc'], usage: 'list-components | lc', description: 'List all declared components.' },
    { names: ['list-types', 'lty'], usage: 'list-types | lty', description: 'List all declared types.' },
    { names: ['trait', 't'], usage: 'trait | t <trait-name>', description: 'Show documentation for a trait.' },
    { names: ['comp', 'c'], usage: 'comp | c <full.component.name>', description: 'Show documentation for a component.' },
    { names: ['type', 'ty'], usage: 'type | ty <type-name>', description: 'Show documentation for a type.' },
    { names: ['ref-trait', 'rt'], usage: 'ref-trait | rt <trait-name>', description: 'Show every trait declaration and its source line.' },
    { names: ['ref-type', 'rty'], usage: 'ref-type | rty <type-name>', description: 'Show every component using a type and its source line.' },
    { names: ['tree'], usage: 'tree <full.component.name>', description: 'Print the hierarchy rooted at the specified component.' },
    { names: ['exit', 'quit'], usage: 'exit | quit', description: 'Leave the documentation browser.' },
] as const

function paint(value: string, code: string, enabled: boolean): string {
    return enabled ? `${code}${value}${ANSI.reset}` : value
}

function display_path(file: string): string {
    if (!path.isAbsolute(file)) return file
    const relative = path.relative(process.cwd(), file)
    return relative && !relative.startsWith('..') ? relative : file
}

function format_location(token: Token): string {
    return `${display_path(token.file)}:${token.line}:${token.column}`
}

function identifier_token(tokens: Token[], name: string): Token | undefined {
    return tokens.find((token) => token.type === TokenType.Identifier && token.lexeme === name)
}

function declaration_identifier_token(
    declaration: Declaration,
    type: DocumentationType,
    name: string,
): Token | undefined {
    switch (type) {
        case DocumentationType.Trait:
            return declaration.type === DeclarationType.Trait && declaration.name === name
                ? identifier_token(declaration.tokens, name)
                : undefined
        case DocumentationType.Component:
            return declaration.type === DeclarationType.Component && declaration.component?.name === name
                ? declaration.component.token
                : undefined
        case DocumentationType.Type:
            return declaration.type === DeclarationType.Type && declaration.type_declaration?.name === name
                ? declaration.type_declaration.token
                : undefined
    }
}

function documentation_type_name(type: DocumentationType): string {
    return DocumentationType[type].toLowerCase()
}

function documentation_entries(larch: Larch): DocumentationEntry[] {
    return Object.entries(larch.documentations).map(([key, documentation]) => {
        const separator = key.lastIndexOf('::')
        return {
            documentation,
            module_name: separator === -1 ? '<main>' : key.slice(0, separator),
        }
    })
}

function short_name(name: string): string {
    const separator = name.lastIndexOf('.')
    return separator === -1 ? name : name.slice(separator + 1)
}

function unique(values: string[]): string[] {
    return [...new Set(values)].sort((left, right) => left.localeCompare(right))
}

function declared_traits(larch: Larch): string[] {
    const traits = Object.values(larch.components).flatMap((component) => component.traits)
    for (const entry of documentation_entries(larch)) {
        if (entry.documentation.type === DocumentationType.Trait) {
            traits.push(entry.documentation.name)
        }
    }
    return unique(traits)
}

function declared_components(larch: Larch): string[] {
    const names = Object.values(larch.components).map((component) => component.qualified_name)
    const declared_names = new Set(names)

    for (const entry of documentation_entries(larch)) {
        if (entry.documentation.type !== DocumentationType.Component) continue
        const name = entry.documentation.name
        const matching_component = Object.values(larch.components).some((component) =>
            component.module_name === entry.module_name && component.name === name,
        )
        if (!matching_component && !declared_names.has(name)) {
            names.push(entry.module_name === '<main>' ? name : `${entry.module_name}.${name}`)
        }
    }

    return unique(names)
}

function declared_types(larch: Larch): string[] {
    const names = Object.values(larch.types).map((type) => type.qualified_name)
    const declared_names = new Set(names)

    for (const entry of documentation_entries(larch)) {
        if (entry.documentation.type !== DocumentationType.Type) continue
        const name = entry.documentation.name
        const matching_type = Object.values(larch.types).some((type) =>
            type.module_name === entry.module_name && type.name === name,
        )
        const display_name = entry.module_name === '<main>' ? name : `${entry.module_name}.${name}`
        if (!matching_type && !declared_names.has(display_name)) names.push(display_name)
    }

    return unique(names)
}

function module_label(module_name: string): string {
    return module_name === '<main>' ? 'main module' : `module ${module_name}`
}

function find_documentation(
    larch: Larch,
    type: DocumentationType,
    name: string,
    module_name?: string,
): DocumentationEntry[] {
    const entries = documentation_entries(larch).filter((entry) =>
        entry.documentation.type === type &&
        (entry.documentation.name === name || entry.documentation.name === short_name(name)),
    )

    if (module_name !== undefined) {
        const local = entries.filter((entry) => entry.module_name === module_name)
        if (local.length > 0) return local
    }

    return entries
}

function find_documentation_references(
    larch: Larch,
    type: DocumentationType,
    name: string,
    module_name?: string,
): DocumentationReference[] {
    const references: DocumentationReference[] = []

    for (const module of Object.values(larch.modules)) {
        if (module_name !== undefined && module.name !== module_name) continue

        const visit = (declarations: Declaration[]): void => {
            for (let index = 0; index < declarations.length; index++) {
                const declaration = declarations[index]
                if (declaration.documentation?.type === type && declaration.documentation.name === name) {
                    // Explicit `doc trait/type NAME` declarations contain the identifier
                    // in their own token list. For implicit documentation syntax, the
                    // documented declaration immediately follows the doc declaration.
                    const token = identifier_token(declaration.tokens, name) ??
                        (index + 1 < declarations.length
                            ? declaration_identifier_token(declarations[index + 1], type, name)
                            : undefined)
                    if (token) references.push({ token })
                }

                // A `use` declaration points at another component's declarations.
                // Those declarations are visited through their owning module instead.
                if (!declaration.component_reference && declaration.children.length > 0) {
                    visit(declaration.children)
                }
            }
        }

        visit(module.declarations)
    }

    return references
}

function print_header(output: NodeJS.WritableStream, title: string, color: boolean): void {
    output.write(`${paint(title, ANSI.bold + ANSI.cyan, color)}\n`)
}

function print_name_list(
    output: NodeJS.WritableStream,
    title: string,
    names: string[],
    color: boolean,
): void {
    print_header(output, title, color)
    if (names.length === 0) {
        output.write('  No declarations found.\n')
        return
    }

    for (const name of names) {
        output.write(`  ${paint(name, ANSI.green, color)}\n`)
    }
    output.write(`${paint(`${names.length} item(s).`, ANSI.dim, color)}\n`)
}

function print_documentation(
    larch: Larch,
    output: NodeJS.WritableStream,
    type: DocumentationType,
    query: string,
    color: boolean,
): void {
    const kind = documentation_type_name(type)
    const target_name = query
    let module_name: string | undefined
    let declaration_token: Token | undefined

    if (type === DocumentationType.Component) {
        const component = resolve_component(larch, query)
        if (component) {
            module_name = component.module_name
            declaration_token = component.token
        } else {
            const candidates = find_documentation(larch, type, query)
            if (candidates.length === 1) module_name = candidates[0].module_name
        }
    } else if (type === DocumentationType.Type) {
        const target_type = resolve_type(larch, query)
        if (target_type) {
            module_name = target_type.module_name
            declaration_token = target_type.token
        } else {
            const candidates = find_documentation(larch, type, query)
            if (candidates.length === 1) module_name = candidates[0].module_name
        }
    }

    let entries = find_documentation(larch, type, target_name, module_name)
    if (entries.length === 0 && type === DocumentationType.Component) {
        const component = resolve_component(larch, query)
        if (component) entries = find_documentation(larch, type, component.name, component.module_name)
    }
    if (entries.length === 0 && type === DocumentationType.Type) {
        const resolved = resolve_type(larch, query)
        if (resolved) entries = find_documentation(larch, type, resolved.name, resolved.module_name)
    }

    print_header(output, `${kind}: ${query}`, color)
    if (declaration_token) {
        output.write(`  Declared at: ${paint(format_location(declaration_token), ANSI.yellow, color)}\n`)
    }
    if (entries.length === 0) {
        output.write(`  No documentation declared for ${kind} "${query}".\n`)
        return
    }

    for (let index = 0; index < entries.length; index++) {
        const entry = entries[index]
        if (entries.length > 1) {
            output.write(`  ${paint(module_label(entry.module_name), ANSI.yellow, color)}\n`)
        }
        const lines = entry.documentation.content.split(/\r\n|\r|\n/)
        for (const line of lines) output.write(`  ${line}\n`)
        if (index < entries.length - 1) output.write('\n')
    }
}

function resolve_component(larch: Larch, query: string): Component | undefined {
    const exact = larch.components[query]
    if (exact) return exact
    const candidates = Object.values(larch.components).filter((component) => component.name === query)
    return candidates.length === 1 ? candidates[0] : undefined
}

function resolve_type(larch: Larch, query: string): Type | undefined {
    const exact = larch.types[query]
    if (exact) return exact
    const candidates = Object.values(larch.types).filter((type) => type.name === query)
    return candidates.length === 1 ? candidates[0] : undefined
}

function print_trait_references(
    larch: Larch,
    output: NodeJS.WritableStream,
    trait_name: string,
    color: boolean,
): void {
    print_header(output, `trait references: ${trait_name}`, color)
    const references: TraitReference[] = []

    for (const component of Object.values(larch.components)) {
        for (const declaration of component.declarations) {
            if (declaration.type !== DeclarationType.Trait || declaration.name !== trait_name) continue
            const token = identifier_token(declaration.tokens, trait_name)
            if (token) references.push({ component, token })
        }
    }

    const documentation_references = find_documentation_references(
        larch,
        DocumentationType.Trait,
        short_name(trait_name),
    )

    if (references.length === 0 && documentation_references.length === 0) {
        output.write(`  No trait declarations or documentation found for "${trait_name}".\n`)
        return
    }

    for (const reference of references) {
        const location = format_location(reference.token)
        output.write(`  ${paint(reference.component.qualified_name, ANSI.green, color)}  ${paint(location, ANSI.yellow, color)}\n`)
    }
    for (const reference of documentation_references) {
        const location = format_location(reference.token)
        output.write(`  ${paint(`doc trait ${short_name(trait_name)}`, ANSI.magenta, color)}  ${paint(location, ANSI.yellow, color)}\n`)
    }
    output.write(`${paint(`${references.length} trait declaration(s), ${documentation_references.length} documentation declaration(s).`, ANSI.dim, color)}\n`)
}

function print_type_references(
    larch: Larch,
    output: NodeJS.WritableStream,
    type_name: string,
    color: boolean,
): void {
    const resolved_type = resolve_type(larch, type_name)
    const lookup_name = resolved_type?.name ?? short_name(type_name)
    print_header(output, `components using type: ${type_name}`, color)

    const references = Object.values(larch.components).filter((component) => {
        if (component.type !== lookup_name) return false
        if (!resolved_type) return true

        const local_type_key = component.module_name === '<main>'
            ? component.type
            : `${component.module_name}.${component.type}`
        const local_type = larch.types[local_type_key]
        if (local_type) return local_type === resolved_type

        const candidates = Object.values(larch.types).filter((type) => type.name === component.type)
        return candidates.length === 1 && candidates[0] === resolved_type
    })
    const documentation_references = find_documentation_references(
        larch,
        DocumentationType.Type,
        lookup_name,
        resolved_type?.module_name,
    )

    if (references.length === 0 && documentation_references.length === 0) {
        output.write(`  No type references or documentation declarations found for \"${type_name}\".\n`)
        return
    }

    for (const component of references) {
        const token = component.type_token
        if (!token) continue
        const location = format_location(token)
        output.write(`  ${paint(component.qualified_name, ANSI.green, color)}  ${paint(location, ANSI.yellow, color)}\n`)
    }
    for (const reference of documentation_references) {
        const location = format_location(reference.token)
        output.write(`  ${paint(`doc type ${lookup_name}`, ANSI.magenta, color)}  ${paint(location, ANSI.yellow, color)}\n`)
    }
    output.write(`${paint(`${references.length} component(s), ${documentation_references.length} documentation declaration(s).`, ANSI.dim, color)}\n`)
}

function component_children(component: Component): ComponentChild[] {
    const children: ComponentChild[] = []
    for (const declaration of component.declarations) {
        if (declaration.type !== DeclarationType.Component || !declaration.component) continue
        if (declaration.component_reference) {
            children.push({ reference: declaration })
        } else {
            children.push({ component: declaration.component })
        }
    }
    return children
}

function print_component_tree(
    output: NodeJS.WritableStream,
    component: Component,
    color: boolean,
): void {
    print_header(output, `component tree: ${component.qualified_name}`, color)

    const printed = new Set<Component>()
    const print_component = (
        current: Component,
        prefix: string,
        is_last: boolean,
        is_root: boolean,
    ): void => {
        const branch = is_root ? '' : (is_last ? '└── ' : '├── ')
        const type_suffix = current.type ? ` : ${current.type}` : ''
        output.write(`${prefix}${branch}${paint(current.name + type_suffix, ANSI.green, color)}\n`)
        printed.add(current)

        const children = component_children(current)
        const child_prefix = is_root ? '' : prefix + (is_last ? '    ' : '│   ')
        for (let index = 0; index < children.length; index++) {
            const child = children[index]
            const last = index === children.length - 1
            if (child.component) {
                if (!printed.has(child.component)) {
                    print_component(child.component, child_prefix, last, false)
                }
            } else if (child.reference) {
                const target = child.reference.component
                const label = `use ${child.reference.name ?? target?.qualified_name ?? '<unresolved>'}`
                const suffix = target ? ` → ${target.qualified_name}` : ''
                const branch_label = child_prefix + (last ? '└── ' : '├── ')
                output.write(`${branch_label}${paint(label + suffix, ANSI.magenta, color)}\n`)
            }
        }
    }

    print_component(component, '', true, true)
}

function wrap_help_text(value: string, width: number): string[] {
    const words = value.split(/\s+/).filter(Boolean)
    const lines: string[] = []
    let line = ''

    for (const word of words) {
        if (!line) {
            line = word
            continue
        }
        if (line.length + 1 + word.length <= width) {
            line += ` ${word}`
        } else {
            lines.push(line)
            line = word
        }
    }

    if (line) lines.push(line)
    return lines.length > 0 ? lines : ['']
}

function show_help(output: NodeJS.WritableStream, color: boolean): void {
    print_header(output, 'Larch documentation browser', color)
    output.write('Commands:\n')

    const usage_width = Math.max(...COMMANDS.map((command) => command.usage.length))
    const description_column = 2 + usage_width + 2
    const description_width = Math.max(1, HELP_MAX_COLUMNS - description_column)

    for (const command of COMMANDS) {
        const usage = `  ${command.usage.padEnd(usage_width)}  `
        const description_lines = wrap_help_text(command.description, description_width)
        output.write(`${paint(usage, ANSI.green, color)}${description_lines[0]}\n`)
        for (const line of description_lines.slice(1)) {
            output.write(`${' '.repeat(description_column)}${line}\n`)
        }
    }
    output.write('\nPress TAB to complete commands and their arguments. Use Ctrl+D or exit to leave.\n')
}

function normalize_command(command: string): string | undefined {
    return COMMANDS.find((entry) => (entry.names as readonly string[]).includes(command))?.names[0]
}

function complete_input(larch: Larch, line: string): [string[], string] {
    const trimmed = line.trimStart()
    const has_parameter_space = /\s/.test(trimmed)
    if (!has_parameter_space) {
        const matches = COMMANDS.flatMap((command) => command.names)
            .filter((name) => name.startsWith(trimmed))
        return [matches, trimmed]
    }

    const command_name = trimmed.slice(0, trimmed.search(/\s/))
    const canonical_command = normalize_command(command_name)
    if (!canonical_command) return [[], '']

    const argument_start = trimmed.search(/\s/) + 1
    const argument_text = trimmed.slice(argument_start)
    if (/\s/.test(argument_text.trim())) return [[], '']
    const prefix = argument_text.trimStart()

    let values: string[] = []
    switch (canonical_command) {
        case 'trait':
        case 'ref-trait':
            values = declared_traits(larch)
            break
        case 'comp':
        case 'tree':
            values = declared_components(larch)
            break
        case 'type':
        case 'ref-type':
            values = declared_types(larch)
            break
    }

    return [values.filter((value) => value.startsWith(prefix)), prefix]
}

function execute_command(
    larch: Larch,
    output: NodeJS.WritableStream,
    line: string,
    color: boolean,
    close: () => void,
): void {
    const trimmed = line.trim()
    if (!trimmed) return

    const [input_command, ...arguments_] = trimmed.split(/\s+/)
    const command = normalize_command(input_command)
    if (!command) {
        output.write(`${paint('Unknown command.', ANSI.red, color)} Type "help" to see available commands.\n`)
        return
    }

    const needs_argument = ['trait', 'comp', 'type', 'ref-trait', 'ref-type', 'tree'].includes(command)
    if (needs_argument && arguments_.length !== 1) {
        output.write(`Usage: ${COMMANDS.find((entry) => entry.names[0] === command)?.usage}\n`)
        return
    }
    if (!needs_argument && arguments_.length > 0) {
        output.write(`Command "${input_command}" does not accept arguments.\n`)
        return
    }

    switch (command) {
        case 'help':
            show_help(output, color)
            break
        case 'list-traits':
            print_name_list(output, 'declared traits', declared_traits(larch), color)
            break
        case 'list-components':
            print_name_list(output, 'declared components', declared_components(larch), color)
            break
        case 'list-types':
            print_name_list(output, 'declared types', declared_types(larch), color)
            break
        case 'trait':
            print_documentation(larch, output, DocumentationType.Trait, arguments_[0], color)
            break
        case 'comp': {
            const component = resolve_component(larch, arguments_[0])
            if (!component && Object.values(larch.components).some((item) => item.name === arguments_[0])) {
                output.write(`Component name "${arguments_[0]}" is ambiguous; use its full component name.\n`)
                break
            }
            print_documentation(larch, output, DocumentationType.Component, arguments_[0], color)
            break
        }
        case 'type': {
            const type = resolve_type(larch, arguments_[0])
            if (!type && Object.values(larch.types).some((item) => item.name === arguments_[0])) {
                output.write(`Type name "${arguments_[0]}" is ambiguous; use its qualified name.\n`)
                break
            }
            print_documentation(larch, output, DocumentationType.Type, arguments_[0], color)
            break
        }
        case 'ref-trait':
            print_trait_references(larch, output, arguments_[0], color)
            break
        case 'ref-type':
            print_type_references(larch, output, arguments_[0], color)
            break
        case 'tree': {
            const component = larch.components[arguments_[0]]
            if (!component) {
                output.write(`Component "${arguments_[0]}" was not found. Use its full component name.\n`)
                break
            }
            print_component_tree(output, component, color)
            break
        }
        case 'exit':
            output.write('Leaving documentation browser.\n')
            close()
            break
    }
}

/** Start the interactive documentation browser for a compiled Larch model. */
export function start_doc_mode(larch: Larch, options: DocModeOptions = {}): void {
    const input = options.input ?? process.stdin
    const output = options.output ?? process.stdout
    const color = options.color ?? true
    const terminal = Boolean(
        'isTTY' in input && input.isTTY &&
        'isTTY' in output && output.isTTY,
    )

    output.write(`${paint('Larch documentation browser', ANSI.bold + ANSI.cyan, color)}\n`)
    output.write('Type "help" for commands. Press TAB to complete commands and arguments.\n')

    const interface_ = readline.createInterface({
        input,
        output,
        terminal,
        completer: (line: string) => complete_input(larch, line),
    })

    interface_.setPrompt(`${paint('larch-doc', ANSI.cyan + ANSI.bold, color)}${paint('> ', ANSI.dim, color)}`)
    let closed = false
    interface_.on('line', (line: string) => {
        execute_command(larch, output, line, color, () => {
            closed = true
            interface_.close()
        })
        if (terminal && !closed) interface_.prompt()
    })
    interface_.on('SIGINT', () => {
        output.write('\n')
        closed = true
        interface_.close()
    })
    interface_.on('close', () => { closed = true })

    if (terminal) interface_.prompt()
}
