import {
    Component,
    Condition,
    Declaration,
    DeclarationType,
    DocumentationType,
    Larch,
    LarchDiagnosticNote,
    LarchError,
    Token,
    TokenType,
    Type,
} from '../types.js'

interface TypeResolution {
    type?: Type
    error?: string
}

interface RequirementOrigin {
    kind: 'component' | 'type'
    name: string
    module_name: string
}

interface RequirementInfo {
    traits: string[]
    token?: Token
    origin: RequirementOrigin
}

interface ConditionalRequirementInfo {
    condition: Condition
    origin: RequirementOrigin
}

interface MissingRequirementGroup {
    traits: string[]
    declarations: RequirementInfo[]
}

/**
 * Interpret a compiled Larch model and validate its architectural constraints.
 *
 * Requirements declared directly in a component describe constraints for its
 * descendants. They are inherited by every level below that component, never
 * by the component declaring them or by its ancestors. Component-level
 * conditions (`when`) are inherited and evaluated against each descendant.
 * Type requirements and type-level conditions are evaluated against the
 * component using that type.
 *
 * Every diagnostic is retained so analysis can continue after failures.
 */
export function larch_run(larch: Larch): boolean {
    // Keep lexer/parser diagnostics, but make semantic execution repeatable.
    larch.errors = larch.errors.filter((error) => error.phase !== 'semantic')

    const visited = new WeakMap<Component, Set<string>>()
    const recursion_stack: Component[] = []

    const roots = Object.values(larch.components).filter((component) => component.parent === null)

    for (const root of roots) {
        validate_component(
            larch,
            root,
            [],
            [],
            root.qualified_name,
            recursion_stack,
            visited,
        )
    }

    return larch.errors.length === 0
}

function validate_component(
    larch: Larch,
    component: Component,
    inherited_requirements: RequirementInfo[],
    inherited_conditions: ConditionalRequirementInfo[],
    instance_path: string,
    recursion_stack: Component[],
    visited: WeakMap<Component, Set<string>>,
): void {
    if (recursion_stack.includes(component)) {
        add_semantic_error(
            larch,
            component.token,
            `Cyclic component composition detected: ${[...recursion_stack, component]
                .map(({ qualified_name }) => qualified_name)
                .join(' -> ')}.`,
            component_documentation_notes(larch, component),
        )
        return
    }

    const context_key = JSON.stringify({
        requirements: inherited_requirements.map(requirement_identity),
        conditions: inherited_conditions.map(condition_identity),
    })

    let component_contexts = visited.get(component)
    if (!component_contexts) {
        component_contexts = new Set<string>()
        visited.set(component, component_contexts)
    }
    if (component_contexts.has(context_key)) {
        return
    }
    component_contexts.add(context_key)

    recursion_stack.push(component)

    // Requirements and conditions declared by ancestors constrain this
    // component. A component's own `when` clauses are passed to its children
    // and are never evaluated against the declaring component itself.
    const applicable_requirements = [...inherited_requirements]
    for (const inherited_condition of inherited_conditions) {
        if (condition_matches(inherited_condition.condition, component.traits)) {
            applicable_requirements.push(...condition_requirements(
                inherited_condition.condition,
                inherited_condition.origin,
            ))
        }
    }

    // Type constraints are local to this component instance. They are kept
    // separate from inherited/component requirements so they can never flow
    // into descendant_requirements below.
    const local_type_requirements: RequirementInfo[] = []
    let resolved_type: Type | undefined
    if (component.type) {
        const resolution = resolve_type(larch, component)
        if (!resolution.type) {
            add_semantic_error(
                larch,
                component.type_token ?? component.token,
                resolution.error ?? `Type "${component.type}" could not be resolved for component "${component.qualified_name}".`,
                component_documentation_notes(larch, component),
            )
        } else {
            resolved_type = resolution.type
            local_type_requirements.push(...direct_requirements(
                resolved_type.requirements,
                resolved_type.declarations,
                { kind: 'type', name: resolved_type.name, module_name: resolved_type.module_name },
            ))
            for (const condition of resolved_type.conditions) {
                if (condition_matches(condition, component.traits)) {
                    local_type_requirements.push(...condition_requirements(
                        condition,
                        { kind: 'type', name: resolved_type.name, module_name: resolved_type.module_name },
                    ))
                }
            }
        }
    }

    const effective_requirements = unique_requirements([
        ...applicable_requirements,
        ...local_type_requirements,
    ])
    const missing_requirements = group_missing_requirements(
        effective_requirements.filter((requirement) =>
            !requirement.traits.some((trait) => component.traits.includes(trait)),
        ),
    )

    if (missing_requirements.length > 0) {
        const formatted = missing_requirements
            .map(({ traits }) => `(${traits.join(' or ')})`)
            .join(', ')
        const available = component.traits.length > 0 ? component.traits.join(', ') : 'none'
        const notes = build_missing_trait_notes(
            larch,
            component,
            resolved_type,
            missing_requirements,
        )

        add_semantic_error(
            larch,
            component.token,
            `Component "${instance_path}" is missing required trait(s): ${formatted}. Traits provided: ${available}.`,
            notes,
        )
    }

    // A component's own `req` declarations constrain only its descendants.
    // They are deliberately not included in the requirements applied above.
    const component_origin: RequirementOrigin = {
        kind: 'component',
        name: component.name,
        module_name: component.module_name,
    }
    // Deliberately do not include local_type_requirements here: requirements
    // declared by a type (including its when clauses) constrain only the
    // component using that type. Only component-level req declarations
    // cascade to children.
    const descendant_requirements = unique_requirements([
        ...inherited_requirements,
        ...direct_requirements(
            component.requirements,
            component.declarations,
            component_origin,
        ),
    ])
    const descendant_conditions = unique_conditions([
        ...inherited_conditions,
        ...component.conditions.map((condition) => ({
            condition,
            origin: component_origin,
        })),
    ])

    for (const declaration of component.declarations) {
        if (!declaration.component) {
            continue
        }

        const child = declaration.component
        const child_name = declaration.component_reference
            ? `${instance_path}.${child.name} (use ${child.qualified_name})`
            : `${instance_path}.${child.name}`

        validate_component(
            larch,
            child,
            descendant_requirements,
            descendant_conditions,
            child_name,
            recursion_stack,
            visited,
        )
    }

    recursion_stack.pop()
}

function condition_identity(inherited: ConditionalRequirementInfo): object {
    return {
        traits: inherited.condition.traits,
        operators: inherited.condition.operators,
        requirements: condition_requirements(inherited.condition, inherited.origin)
            .map(requirement_identity),
        origin: inherited.origin,
    }
}

function unique_conditions(
    conditions: ConditionalRequirementInfo[],
): ConditionalRequirementInfo[] {
    const seen = new Set<string>()
    const unique: ConditionalRequirementInfo[] = []

    for (const inherited of conditions) {
        const key = JSON.stringify(condition_identity(inherited))
        if (!seen.has(key)) {
            seen.add(key)
            unique.push(inherited)
        }
    }

    return unique
}

/** AND binds more tightly than OR; operators otherwise retain source order. */
function condition_matches(condition: Condition, traits: string[]): boolean {
    if (condition.traits.length === 0) {
        return false
    }

    const available = new Set(traits)
    const or_groups: boolean[] = []
    let and_group = available.has(condition.traits[0])

    for (let index = 0; index < condition.operators.length; index++) {
        const operator = condition.operators[index]
        const next_trait = condition.traits[index + 1]
        const next_matches = next_trait !== undefined && available.has(next_trait)

        if (operator === 'and') {
            and_group = and_group && next_matches
        } else {
            or_groups.push(and_group)
            and_group = next_matches
        }
    }

    or_groups.push(and_group)
    return or_groups.some(Boolean)
}

function direct_requirements(
    requirements: string[][],
    declarations: Declaration[],
    origin: RequirementOrigin,
): RequirementInfo[] {
    const requirement_declarations = declarations.filter(
        (declaration) => declaration.type === DeclarationType.Requirement,
    )

    return requirements.map((traits, index) => ({
        traits: [...traits],
        token: requirement_declarations[index]?.tokens[0],
        origin,
    }))
}

function condition_requirements(
    condition: Condition,
    origin: RequirementOrigin,
): RequirementInfo[] {
    // The req declarations inside a when are stored in condition.declarations.
    return direct_requirements(condition.requirements, condition.declarations, origin)
}

function requirement_identity(requirement: RequirementInfo): object {
    const token = requirement.token
    return {
        traits: requirement.traits,
        file: token?.file,
        line: token?.line,
        column: token?.column,
        origin: requirement.origin,
    }
}

function unique_requirements(requirements: RequirementInfo[]): RequirementInfo[] {
    const seen = new Set<string>()
    const unique: RequirementInfo[] = []

    for (const requirement of requirements) {
        const key = JSON.stringify(requirement_identity(requirement))
        if (!seen.has(key)) {
            seen.add(key)
            unique.push(requirement)
        }
    }

    return unique
}

function group_missing_requirements(requirements: RequirementInfo[]): MissingRequirementGroup[] {
    const groups = new Map<string, MissingRequirementGroup>()

    for (const requirement of requirements) {
        // The order of alternatives does not change the meaning of an OR req.
        const key = JSON.stringify([...requirement.traits].sort())
        const group = groups.get(key)
        if (group) {
            group.declarations.push(requirement)
        } else {
            groups.set(key, {
                traits: [...requirement.traits],
                declarations: [requirement],
            })
        }
    }

    return [...groups.values()]
}

function build_missing_trait_notes(
    larch: Larch,
    component: Component,
    resolved_type: Type | undefined,
    missing: MissingRequirementGroup[],
): LarchDiagnosticNote[] {
    const notes: LarchDiagnosticNote[] = []
    const seen = new Set<string>()

    const add_note = (note: LarchDiagnosticNote) => {
        const token_key = note.token
            ? `${note.token.file}:${note.token.line}:${note.token.column}`
            : ''
        const key = `${note.message}\u0000${token_key}`
        if (!seen.has(key)) {
            seen.add(key)
            notes.push(note)
        }
    }

    // Put the source declarations first so the user can immediately locate
    // the req that introduced each failed constraint.
    for (const group of missing) {
        for (const declaration of group.declarations) {
            if (!declaration.token) continue
            add_note({
                message: `Requirement (${group.traits.join(' or ')}) declared by ${declaration.origin.kind} "${declaration.origin.name}" here.`,
                token: declaration.token,
            })
        }
    }

    add_documentation_note(
        larch,
        notes,
        seen,
        DocumentationType.Component,
        component.name,
        component.module_name,
        `Component \"${component.name}\" documentation`,
    )

    if (resolved_type) {
        add_documentation_note(
            larch,
            notes,
            seen,
            DocumentationType.Type,
            resolved_type.name,
            resolved_type.module_name,
            `Type "${resolved_type.name}" documentation`,
        )
    }

    for (const group of missing) {
        for (const declaration of group.declarations) {
            if (declaration.origin.kind === 'component') {
                add_documentation_note(
                    larch,
                    notes,
                    seen,
                    DocumentationType.Component,
                    declaration.origin.name,
                    declaration.origin.module_name,
                    `Declaring component "${declaration.origin.name}" documentation`,
                )
            } else {
                add_documentation_note(
                    larch,
                    notes,
                    seen,
                    DocumentationType.Type,
                    declaration.origin.name,
                    declaration.origin.module_name,
                    `Declaring type "${declaration.origin.name}" documentation`,
                )
            }

            for (const trait of declaration.traits) {
                add_documentation_note(
                    larch,
                    notes,
                    seen,
                    DocumentationType.Trait,
                    trait,
                    declaration.origin.module_name,
                    `Trait "${trait}" documentation`,
                )
            }
        }
    }

    return notes
}

function component_documentation_notes(larch: Larch, component: Component): LarchDiagnosticNote[] {
    const notes: LarchDiagnosticNote[] = []
    const content = find_documentation(
        larch,
        DocumentationType.Component,
        component.name,
        component.module_name,
    )
    if (content) {
        notes.push({ message: `Component "${component.name}" documentation: ${content}` })
    }
    return notes
}

function add_documentation_note(
    larch: Larch,
    notes: LarchDiagnosticNote[],
    seen: Set<string>,
    type: DocumentationType,
    name: string,
    module_name: string,
    label: string,
): void {
    const content = find_documentation(larch, type, name, module_name)
    if (!content) return

    const message = `${label}: ${content}`
    const key = `documentation:${type}:${module_name}:${name}`
    if (!seen.has(key)) {
        seen.add(key)
        notes.push({ message })
    }
}

function find_documentation(
    larch: Larch,
    type: DocumentationType,
    name: string,
    module_name: string,
): string | undefined {
    const type_name = DocumentationType[type].toLowerCase()
    const module_prefix = module_name === '<main>' ? '' : `${module_name}::`
    const local_key = `${module_prefix}${type_name}:${name}`
    const local = larch.documentations[local_key]
    if (local) return local.content

    // A trait may be documented in the importing module even when its req is
    // declared in an imported type/component module. Use that only when unique.
    const matching = Object.entries(larch.documentations).filter(([key]) =>
        key.endsWith(`::${type_name}:${name}`) || key === `${type_name}:${name}`,
    )
    return matching.length === 1 ? matching[0][1].content : undefined
}

function resolve_type(larch: Larch, component: Component): TypeResolution {
    const name = component.type!
    const local_key = component.module_name === '<main>'
        ? name
        : `${component.module_name}.${name}`
    const local_type = larch.types[local_key]

    if (local_type) {
        return { type: local_type }
    }

    const candidates = Object.values(larch.types).filter((type) => type.name === name)
    if (candidates.length === 1) {
        return { type: candidates[0] }
    }

    if (candidates.length > 1) {
        return {
            error: `Type "${name}" used by component "${component.qualified_name}" is ambiguous; it is declared in multiple modules.`,
        }
    }

    return {
        error: `Type "${name}" used by component "${component.qualified_name}" was not declared.`,
    }
}

function add_semantic_error(
    larch: Larch,
    token: Token | undefined,
    error: string,
    notes: LarchDiagnosticNote[] = [],
): void {
    larch.errors.push({
        first: token ?? fallback_token(),
        last: null,
        error,
        phase: 'semantic',
        ...(notes.length > 0 ? { notes } : {}),
    } satisfies LarchError)
}

function fallback_token(): Token {
    return {
        type: TokenType.Unknown,
        lexeme: '<semantic>',
        line: 1,
        column: 1,
        file: '<unknown>',
    }
}
