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
    Use,
}

export interface Declaration {
    tokens: Token[]
    type: DeclarationType
    children: Declaration[]
}

export interface Component {
    name: string
    type: string | null
    declarations: Declaration[]
}

export interface Type {
    name: string
    declarations: Declaration[]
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

export interface LarchError {
    first: Token
    last: Token | null
    error: string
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
