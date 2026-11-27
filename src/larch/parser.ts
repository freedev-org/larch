import * as fs from 'node:fs'
import * as path from 'node:path'

import { larch_lexer } from './lexer.js'
import * as rbuf from '../rbuf.js'
import {
    Component,
    Condition,
    Declaration,
    DeclarationType,
    Documentation,
    DocumentationType,
    Larch,
    Module,
    Token,
    TokenType,
    Type,
} from '../types.js'

const DOCUMENTATION_TYPES: Record<string, DocumentationType> = {
    type: DocumentationType.Type,
    comp: DocumentationType.Component,
    trait: DocumentationType.Trait,
}

interface ParseContext {
    component: Component | null
    type: Type | null
    condition: Condition | null
    declarations: Declaration[]
}

interface PendingUse {
    declaration: Declaration
    module: Module
    context: ParseContext
    target_module: string | null
    target_name: string
    token: Token
}

class ParseSession {
    readonly pending_uses: PendingUse[] = []

    constructor(private readonly larch: Larch) {}

    resolve_pending_uses(): void {
        for (const pending of this.pending_uses) {
            const component = this.resolve_component(pending)

            if (!component) {
                this.larch.errors.push({
                    first: pending.token,
                    last: null,
                    error: `Component \"${pending.target_module ? `${pending.target_module}.` : ''}${pending.target_name}\" could not be resolved for use.`,
                })
                continue
            }

            pending.declaration.component = component
            pending.declaration.children = component.declarations
            pending.declaration.name = component.name
        }

        this.pending_uses.length = 0
    }

    private resolve_component(pending: PendingUse): Component | undefined {
        const { module, context, target_module, target_name } = pending

        if (target_module) {
            const exact = this.larch.components[`${target_module}.${target_name}`]
            if (exact) {
                return exact
            }

            return this.find_unique_component(target_module, target_name)
        }

        let parent = context.component
        while (parent) {
            if (parent.name === target_name) {
                return parent
            }

            const nested = this.larch.components[`${parent.qualified_name}.${target_name}`]
            if (nested) {
                return nested
            }
            parent = parent.parent
        }

        const root_key = module.name === '<main>' ? target_name : `${module.name}.${target_name}`
        const root = this.larch.components[root_key]
        if (root) {
            return root
        }

        return this.find_unique_component(module.name, target_name)
    }

    private find_unique_component(module_name: string, name: string): Component | undefined {
        const candidates = Object.values(this.larch.components).filter((component) =>
            component.module_name === module_name && component.name === name,
        )

        return candidates.length === 1 ? candidates[0] : undefined
    }
}

class Parser {
    private position = 0
    private readonly initial_error_count: number

    constructor(
        private readonly larch: Larch,
        private readonly module: Module,
        private readonly session: ParseSession,
    ) {
        this.initial_error_count = larch.errors.length
    }

    parse(): boolean {
        const context: ParseContext = {
            component: null,
            type: null,
            condition: null,
            declarations: this.module.declarations,
        }

        while (!this.at_end()) {
            const start = this.position
            const errors_before = this.larch.errors.length
            const declaration = this.parse_module_declaration(context)

            if (declaration) {
                context.declarations.push(declaration)
            } else if (this.larch.errors.length > errors_before) {
                this.synchronize_after_error(start, ['doc', 'type', 'comp', 'import'])
            }

            if (this.position === start) {
                this.report(this.peek(), 'Unexpected token at module scope.')
                this.synchronize_after_error(start, ['doc', 'type', 'comp', 'import'])
            }
        }

        return this.larch.errors.length === this.initial_error_count
    }

    private parse_module_declaration(context: ParseContext): Declaration | null {
        const token = this.peek()

        if (!token) {
            return null
        }

        if (this.is_keyword('doc')) {
            return this.parse_documentation()
        }

        if (this.is_keyword('type')) {
            return this.parse_type()
        }

        if (this.is_keyword('comp')) {
            return this.parse_component(context)
        }

        if (this.is_keyword('import')) {
            return this.parse_import()
        }

        this.report(token, `Declaration "${token.lexeme}" is not allowed at module scope.`)
        return null
    }

    private parse_type(): Declaration | null {
        const start = this.position
        this.advance() // type

        const name_token = this.expect(TokenType.Identifier, 'Expected a type name.')
        if (!name_token) {
            return null
        }

        const qualified_name = this.make_qualified_name(name_token.lexeme)
        const type: Type = {
            name: name_token.lexeme,
            qualified_name,
            module_name: this.module.name,
            declarations: [],
            requirements: [],
            conditions: [],
            token: name_token,
        }

        const key = qualified_name
        if (this.larch.types[key]) {
            this.report(name_token, `Type "${name_token.lexeme}" is already declared.`)
        } else {
            this.larch.types[key] = type
        }

        const declaration: Declaration = {
            type: DeclarationType.Type,
            tokens: [],
            children: type.declarations,
            name: type.name,
            type_declaration: type,
        }

        if (this.match(TokenType.OpenBrace)) {
            const context: ParseContext = {
                component: null,
                type,
                condition: null,
                declarations: type.declarations,
            }

            while (!this.at_end() && !this.check(TokenType.CloseBrace)) {
                const child_start = this.position
                const errors_before = this.larch.errors.length
                let child: Declaration | null = null

                if (this.is_keyword('when')) {
                    child = this.parse_when(context)
                } else if (this.is_keyword('req')) {
                    child = this.parse_requirement(context)
                } else {
                    this.report(this.peek(), 'Only req and when declarations are allowed inside type bodies.')
                }

                if (child) {
                    context.declarations.push(child)
                } else if (this.larch.errors.length > errors_before) {
                    this.synchronize_after_error(child_start, ['req', 'when'])
                }

                if (this.position === child_start) {
                    this.advance()
                }
            }

            this.expect(TokenType.CloseBrace, 'Expected "}" to close the type body.')
        }

        declaration.tokens = this.module.tokens.slice(start, this.position)
        return declaration
    }

    private parse_component(parent_context: ParseContext): Declaration | null {
        const start = this.position
        this.advance() // comp

        const name_token = this.expect(TokenType.Identifier, 'Expected a component name.')
        if (!name_token) {
            return null
        }

        let component_type: string | null = null
        let component_type_token: Token | undefined
        if (this.match(TokenType.Colon)) {
            const type_token = this.expect(TokenType.Identifier, 'Expected a component type after ":".')
            if (!type_token) {
                return null
            }
            component_type = type_token.lexeme
            component_type_token = type_token
        }

        const parent = parent_context.component
        const qualified_name = this.make_component_qualified_name(name_token.lexeme, parent)
        const component: Component = {
            name: name_token.lexeme,
            qualified_name,
            module_name: this.module.name,
            type: component_type,
            parent,
            declarations: [],
            traits: [],
            requirements: [],
            conditions: [],
            token: name_token,
            type_token: component_type_token,
        }

        if (this.larch.components[qualified_name]) {
            this.report(name_token, `Component "${name_token.lexeme}" is already declared in this scope.`)
        } else {
            this.larch.components[qualified_name] = component
        }

        const declaration: Declaration = {
            type: DeclarationType.Component,
            tokens: [],
            children: component.declarations,
            name: component.name,
            component,
        }

        if (!this.expect(TokenType.OpenBrace, 'Expected "{" to open the component body.')) {
            declaration.tokens = this.module.tokens.slice(start, this.position)
            return declaration
        }

        const context: ParseContext = {
            component,
            type: null,
            condition: null,
            declarations: component.declarations,
        }

        while (!this.at_end() && !this.check(TokenType.CloseBrace)) {
            const child_start = this.position
            const errors_before = this.larch.errors.length
            let child: Declaration | null = null

            if (this.is_keyword('doc')) {
                child = this.parse_documentation()
            } else if (this.is_keyword('trait')) {
                child = this.parse_trait(context)
            } else if (this.is_keyword('req')) {
                child = this.parse_requirement(context)
            } else if (this.is_keyword('use')) {
                child = this.parse_use(context)
            } else if (this.is_keyword('when')) {
                child = this.parse_when(context)
            } else if (this.is_keyword('comp')) {
                child = this.parse_component(context)
            } else {
                this.report(this.peek(), 'Only trait, req, use, when, comp and doc declarations are allowed inside component bodies.')
            }

            if (child) {
                context.declarations.push(child)
            } else if (this.larch.errors.length > errors_before) {
                this.synchronize_after_error(child_start, ['doc', 'trait', 'req', 'use', 'when', 'comp'])
            }

            if (this.position === child_start) {
                this.advance()
            }
        }

        this.expect(TokenType.CloseBrace, 'Expected "}" to close the component body.')
        declaration.tokens = this.module.tokens.slice(start, this.position)
        return declaration
    }

    private parse_documentation(): Declaration | null {
        const start = this.position
        this.advance() // doc
        let type: DocumentationType | null = null
        let name: string | null = null
        let content_token: Token | null = null

        // Explicit target: doc <type> <name> <content>
        if (this.peek()?.type === TokenType.Keyword) {
            const type_token = this.peek()!
            type = DOCUMENTATION_TYPES[type_token.lexeme] ?? null

            if (type === null) {
                this.report(type_token, 'Documentation target must be comp, trait or type.')
                this.advance()
                return null
            }

            this.advance()
            const name_token = this.expect(TokenType.Identifier, 'Expected the name of the documented declaration.')
            if (!name_token) {
                return null
            }
            name = name_token.lexeme
            content_token = this.expect(TokenType.String, 'Expected a string with the documentation content.')
        } else {
            // Implicit target: doc <content> followed immediately by
            // comp/type/trait and its identifier.
            content_token = this.expect(TokenType.String, 'Expected a string with the documentation content.')
            if (!content_token) {
                return null
            }

            const next_declaration = this.peek()
            if (!next_declaration || next_declaration.type !== TokenType.Keyword ||
                !Object.hasOwn(DOCUMENTATION_TYPES, next_declaration.lexeme)) {
                this.report(next_declaration ?? content_token, 'A documentation without an explicit target must be followed by comp, type or trait.')
                return null
            }

            type = DOCUMENTATION_TYPES[next_declaration.lexeme]
            const next_name = this.peek(1)
            if (!next_name || next_name.type !== TokenType.Identifier) {
                this.report(next_name ?? next_declaration, 'Expected the name of the declaration documented by this doc.')
                return null
            }
            name = next_name.lexeme
        }

        if (!content_token) {
            return null
        }

        const documentation: Documentation = {
            type,
            name,
            content: this.decode_string(content_token.lexeme),
        }
        const key = this.make_documentation_key(type, name)
        this.larch.documentations[key] = documentation

        return {
            type: DeclarationType.Documentation,
            tokens: this.module.tokens.slice(start, this.position),
            children: [],
            name,
            documentation,
        }
    }

    private parse_trait(context: ParseContext): Declaration | null {
        const start = this.position
        const token = this.advance()!

        if (!context.component) {
            this.report(token, 'trait declarations are only allowed inside components.')
            return null
        }

        const name_token = this.expect(TokenType.Identifier, 'Expected a trait name.')
        if (!name_token) {
            return null
        }

        context.component.traits.push(name_token.lexeme)

        return {
            type: DeclarationType.Trait,
            tokens: this.module.tokens.slice(start, this.position),
            children: [],
            name: name_token.lexeme,
        }
    }

    private parse_requirement(context: ParseContext): Declaration | null {
        const start = this.position
        const req_token = this.advance()!

        if (!context.component && !context.type && !context.condition) {
            this.report(req_token, 'req declarations are only allowed inside components, types or when bodies.')
            return null
        }

        const first_trait = this.expect(TokenType.Identifier, 'Expected at least one trait name after req.')
        if (!first_trait) {
            return null
        }

        const traits = [first_trait.lexeme]

        while (this.check(TokenType.Operator)) {
            const operator = this.peek()!
            if (operator.lexeme !== 'or') {
                this.report(operator, 'Only the "or" operator can separate traits in a req declaration.')
                this.advance()
                const next = this.expect(TokenType.Identifier, 'Expected a trait name after "or".')
                if (next) {
                    traits.push(next.lexeme)
                }
                continue
            }

            this.advance()
            const next_trait = this.expect(TokenType.Identifier, 'Expected a trait name after "or".')
            if (!next_trait) {
                break
            }
            traits.push(next_trait.lexeme)
        }

        if (context.condition) {
            context.condition.requirements.push(traits)
        } else if (context.component) {
            context.component.requirements.push(traits)
        } else if (context.type) {
            context.type.requirements.push(traits)
        }

        return {
            type: DeclarationType.Requirement,
            tokens: this.module.tokens.slice(start, this.position),
            children: [],
            requirement: traits,
        }
    }

    private parse_when(context: ParseContext): Declaration | null {
        const start = this.position
        const when_token = this.advance()!

        if (!context.component && !context.type) {
            this.report(when_token, 'when declarations are only allowed inside components or types.')
            return null
        }

        const first_trait = this.expect(TokenType.Identifier, 'Expected a trait name after when.')
        if (!first_trait) {
            return null
        }

        const condition: Condition = {
            traits: [first_trait.lexeme],
            operators: [],
            declarations: [],
            requirements: [],
        }

        while (this.check(TokenType.Operator)) {
            const operator = this.advance()!
            condition.operators.push(operator.lexeme as 'and' | 'or')

            const trait = this.expect(TokenType.Identifier, `Expected a trait name after "${operator.lexeme}".`)
            if (!trait) {
                break
            }
            condition.traits.push(trait.lexeme)
        }

        if (!this.expect(TokenType.OpenBrace, 'Expected "{" to open the when body.')) {
            return null
        }

        const declaration: Declaration = {
            type: DeclarationType.When,
            tokens: [],
            children: condition.declarations,
            condition,
        }

        if (context.component) {
            context.component.conditions.push(condition)
        } else if (context.type) {
            context.type.conditions.push(condition)
        }

        const when_context: ParseContext = {
            component: context.component,
            type: context.type,
            condition,
            declarations: condition.declarations,
        }

        while (!this.at_end() && !this.check(TokenType.CloseBrace)) {
            const child_start = this.position
            const errors_before = this.larch.errors.length
            let child: Declaration | null = null

            if (this.is_keyword('req')) {
                child = this.parse_requirement(when_context)
            } else {
                this.report(this.peek(), 'Only req declarations are allowed inside when bodies.')
            }

            if (child) {
                when_context.declarations.push(child)
            } else if (this.larch.errors.length > errors_before) {
                this.synchronize_after_error(child_start, ['req'])
            }

            if (this.position === child_start) {
                this.advance()
            }
        }

        this.expect(TokenType.CloseBrace, 'Expected "}" to close the when body.')
        declaration.tokens = this.module.tokens.slice(start, this.position)
        return declaration
    }

    /**
     * Recover after an invalid declaration without producing one diagnostic
     * for every token that belongs to the same malformed statement.
     *
     * The rest of the starting line is ignored. If a body block appears
     * before the next declaration valid in the current scope, the complete
     * balanced block is skipped as part of the malformed declaration.
     */
    private synchronize_after_error(start_position: number, valid_declarations: readonly string[]): void {
        const start_token = this.module.tokens[start_position]
        if (!start_token) {
            return
        }

        this.position = start_position

        // First discard the entire line containing the invalid declaration.
        while (!this.at_end()) {
            const token = this.peek()!
            if (token.line !== start_token.line) {
                break
            }

            if (token.type === TokenType.OpenBrace) {
                this.skip_balanced_block()
                return
            }

            this.advance()
        }

        // A malformed declaration may put its opening brace on the next
        // line. Look ahead only until a valid declaration or the enclosing
        // body's closing brace is found.
        while (!this.at_end()) {
            const token = this.peek()!

            if (token.type === TokenType.CloseBrace) {
                return
            }

            if (token.type === TokenType.Keyword && valid_declarations.includes(token.lexeme)) {
                return
            }

            if (token.type === TokenType.OpenBrace) {
                this.skip_balanced_block()
                return
            }

            this.advance()
        }
    }

    /** Skips a complete brace-delimited block, including nested blocks. */
    private skip_balanced_block(): void {
        if (!this.match(TokenType.OpenBrace)) {
            return
        }

        let depth = 1
        while (!this.at_end() && depth > 0) {
            const token = this.advance()
            if (token?.type === TokenType.OpenBrace) {
                depth++
            } else if (token?.type === TokenType.CloseBrace) {
                depth--
            }
        }
    }

    private parse_import(): Declaration | null {
        const start = this.position
        const import_token = this.advance()!
        const module_name = this.parse_dotted_identifier('Expected a module name after import.')

        if (!module_name) {
            return null
        }

        const already_imported = Boolean(this.larch.modules[module_name])
        this.load_module(module_name, import_token)

        if (already_imported) {
            return null
        }

        return {
            type: DeclarationType.Import,
            tokens: this.module.tokens.slice(start, this.position),
            children: [],
            module_name,
        }
    }

    private parse_use(context: ParseContext): Declaration | null {
        const start = this.position
        const use_token = this.advance()!
        const names = this.parse_dotted_identifier('Expected a component name after use.')

        if (!names) {
            return null
        }

        const parts = names.split('.')
        let target_module: string | null = null
        const target_name = parts[parts.length - 1]

        if (parts.length > 1) {
            target_module = parts.slice(0, -1).join('.')
            if (!this.load_module(target_module, use_token)) {
                return null
            }
        }

        // Create a component-reference node now, then resolve it after all
        // recursively imported modules have finished parsing. This supports
        // forward declarations and references across circular imports.
        const declaration: Declaration = {
            type: DeclarationType.Component,
            tokens: this.module.tokens.slice(start, this.position),
            children: [],
            name: target_name,
            component_reference: true,
        }

        this.session.pending_uses.push({
            declaration,
            module: this.module,
            context,
            target_module,
            target_name,
            token: use_token,
        })

        return declaration
    }

    private parse_dotted_identifier(error: string): string | null {
        const first = this.expect(TokenType.Identifier, error)
        if (!first) {
            return null
        }

        const parts = [first.lexeme]
        while (this.match(TokenType.Point)) {
            const next = this.expect(TokenType.Identifier, 'Expected an identifier after ".".')
            if (!next) {
                return null
            }
            parts.push(next.lexeme)
        }

        return parts.join('.')
    }

    private load_module(module_name: string, token: Token): Module | null {
        const existing = this.larch.modules[module_name]
        if (existing) {
            return existing
        }

        const module_path = this.resolve_module_path(module_name)
        if (!module_path) {
            this.report(token, `Module "${module_name}" was not found in the current directory or include_paths.`)
            return null
        }

        let file: rbuf.FileBuffered
        try {
            file = rbuf.open(module_path)
        } catch (error) {
            this.report(token, `Unable to open module "${module_name}": ${this.error_message(error)}`)
            return null
        }

        const imported_module: Module = {
            name: module_name,
            path: module_path,
            file,
            tokens: [],
            declarations: [],
        }

        // Register before lexing/parsing to break import cycles.
        this.larch.modules[module_name] = imported_module

        try {
            if (!larch_lexer(this.larch, imported_module)) {
                return imported_module
            }

            new Parser(this.larch, imported_module, this.session).parse()
            return imported_module
        } finally {
            rbuf.close(file)
        }
    }

    private resolve_module_path(module_name: string): string | null {
        const parts = module_name.split('.')
        const relative_path = path.join(...parts.slice(0, -1), `${parts[parts.length - 1]}.larch`)
        const search_paths = [process.cwd(), ...this.larch.config.include_paths]

        for (const base_path of search_paths) {
            const candidate = path.resolve(base_path, relative_path)
            try {
                if (fs.statSync(candidate).isFile()) {
                    return candidate
                }
            } catch {
                // Continue to the next search path.
            }
        }

        return null
    }

    private make_qualified_name(name: string): string {
        return this.module.name === '<main>' ? name : `${this.module.name}.${name}`
    }

    private make_component_qualified_name(name: string, parent: Component | null): string {
        return parent ? `${parent.qualified_name}.${name}` : this.make_qualified_name(name)
    }

    private make_documentation_key(type: DocumentationType, name: string): string {
        const module_prefix = this.module.name === '<main>' ? '' : `${this.module.name}::`
        return `${module_prefix}${DocumentationType[type].toLowerCase()}:${name}`
    }

    private decode_string(lexeme: string): string {
        return lexeme.slice(1, -1).replaceAll('\\`', '`')
    }

    private expect(type: TokenType, error: string): Token | null {
        if (this.check(type)) {
            return this.advance()
        }
        this.report(this.peek(), error)
        return null
    }

    private match(type: TokenType): boolean {
        if (!this.check(type)) {
            return false
        }
        this.advance()
        return true
    }

    private check(type: TokenType): boolean {
        return this.peek()?.type === type
    }

    private is_keyword(lexeme: string): boolean {
        const token = this.peek()
        return token?.type === TokenType.Keyword && token.lexeme === lexeme
    }

    private at_end(): boolean {
        return this.position >= this.module.tokens.length
    }

    private peek(offset = 0): Token | null {
        return this.module.tokens[this.position + offset] ?? null
    }

    private advance(): Token | null {
        if (this.at_end()) {
            return null
        }
        return this.module.tokens[this.position++]
    }

    private report(token: Token | null, error: string): void {
        const previous = this.position > 0 ? this.module.tokens[this.position - 1] : null
        const location = token ?? previous ?? {
            type: TokenType.Unknown,
            lexeme: '<eof>',
            line: 1,
            column: 1,
            file: this.module.path,
        }

        this.larch.errors.push({
            first: location,
            last: null,
            error,
        })
    }

    private error_message(error: unknown): string {
        return error instanceof Error ? error.message : String(error)
    }
}

export function larch_parser(larch: Larch, module: Module): boolean {
    const session = new ParseSession(larch)
    const initial_error_count = larch.errors.length

    new Parser(larch, module, session).parse()
    session.resolve_pending_uses()

    return larch.errors.length === initial_error_count
}
