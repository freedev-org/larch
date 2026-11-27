import { FileBuffered } from './rbuf.js'

export enum TokenType {
    String,
    Identifier,
    OpenBrace,
    CloseBrace,
    Keyword,
    Colon,
    Point,
    Operator,
    Unknown,
}

export interface Token {
    type: TokenType
    lexeme: string
    line: number
    column: number
    file: string
}

export enum DeclarationType {
    Documentation,
    Type,
    Component,
    When,
    Trait,
    Requirement,
    Import,
    Use,
}

export interface Declaration {
    tokens: Token[]
    type: DeclarationType
    children: Declaration[]
    name?: string
    module_name?: string
    component?: Component
    type_declaration?: Type
    condition?: Condition
    requirement?: string[]
    documentation?: Documentation
    component_reference?: boolean
}

export interface Component {
    name: string
    qualified_name: string
    module_name: string
    type: string | null
    parent: Component | null
    declarations: Declaration[]
    traits: string[]
    requirements: string[][]
    conditions: Condition[]
    token?: Token
    type_token?: Token
}

export interface Type {
    name: string
    qualified_name: string
    module_name: string
    declarations: Declaration[]
    requirements: string[][]
    conditions: Condition[]
    token?: Token
}

export interface Condition {
    traits: string[]
    operators: ('and' | 'or')[]
    declarations: Declaration[]
    requirements: string[][]
}

export enum DocumentationType {
    Type,
    Component,
    Trait,
}

export interface Documentation {
    type: DocumentationType
    name: string
    content: string
}

export interface Module {
    name: string
    path: string
    file: FileBuffered
    tokens: Token[]
    declarations: Declaration[]
}

export interface LarchDiagnosticNote {
    message: string
    token?: Token
}

export interface LarchError {
    first: Token
    last: Token | null
    error: string
    phase?: 'semantic'
    notes?: LarchDiagnosticNote[]
}

export interface LarchConfig {
    include_paths: string[]
}

export interface Larch {
    config: LarchConfig
    modules: Record<string, Module>
    components: Record<string, Component>
    types: Record<string, Type>
    documentations: Record<string, Documentation>
    errors: LarchError[]
}
