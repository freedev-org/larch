import {
    Component,
    Condition,
    Larch,
    LarchError,
    Token,
    TokenType,
    Type,
} from '../types.js'

interface TypeResolution {
    type?: Type
    error?: string
}

/**
 * Interpret a compiled Larch model and validate its architectural constraints.
 *
 * Requirements declared directly in a component describe constraints for its
 * descendants. They are inherited by every level below that component.
 * Conditions (`when`) are evaluated against the component being validated;
 * their requirements apply to that component. Requirements declared by a type
 * likewise apply to the component assigned that type, not its descendants.
 *
 * The function appends every semantic diagnostic to `larch.errors` and keeps
 * validating other components after a failure. Running it more than once is
 * safe: diagnostics from a previous semantic run are replaced.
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
    inherited_requirements: string[][],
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
        )
        return
    }

    const context_key = JSON.stringify({
        requirements: normalize_requirements(inherited_requirements),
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

    // Direct requirements from ancestors are inherited. Conditions are local
    // to the component being tested and are evaluated against its own traits.
    const applicable_requirements = [...inherited_requirements]
    for (const condition of component.conditions) {
        if (condition_matches(condition, component.traits)) {
            applicable_requirements.push(...condition.requirements)
        }
    }

    const type_requirements: string[][] = []
    if (component.type) {
        const resolution = resolve_type(larch, component)
        if (!resolution.type) {
            add_semantic_error(
                larch,
                component.type_token ?? component.token,
                resolution.error ?? `Type "${component.type}" could not be resolved for component "${component.qualified_name}".`,
            )
        } else {
            type_requirements.push(...resolution.type.requirements)
            for (const condition of resolution.type.conditions) {
                if (condition_matches(condition, component.traits)) {
                    type_requirements.push(...condition.requirements)
                }
            }
        }
    }

    const effective_requirements = unique_requirements([
        ...applicable_requirements,
        ...type_requirements,
    ])
    const missing_requirements = effective_requirements.filter((requirement) =>
        !requirement.some((trait) => component.traits.includes(trait)),
    )

    if (missing_requirements.length > 0) {
        const formatted = missing_requirements
            .map((requirement) => requirement.join(' or '))
            .map((requirement) => `(${requirement})`)
            .join(', ')
        const available = component.traits.length > 0 ? component.traits.join(', ') : 'none'

        add_semantic_error(
            larch,
            component.token,
            `Component "${instance_path}" is missing required trait(s): ${formatted}. Traits provided: ${available}.`,
        )
    }

    // A component's own `req` declarations constrain only its descendants.
    // They are deliberately not included in `effective_requirements` above,
    // so a child can never impose requirements on its parent.
    // The inherited requirements continue cascading through every level.
    const descendant_requirements = unique_requirements([
        ...inherited_requirements,
        ...component.requirements,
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
            child_name,
            recursion_stack,
            visited,
        )
    }

    recursion_stack.pop()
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

function normalize_requirements(requirements: string[][]): string[][] {
    const seen = new Set<string>()
    const normalized: string[][] = []

    for (const requirement of requirements) {
        const key = JSON.stringify(requirement)
        if (!seen.has(key)) {
            seen.add(key)
            normalized.push([...requirement])
        }
    }

    return normalized
}

function unique_requirements(requirements: string[][]): string[][] {
    return normalize_requirements(requirements)
}

function add_semantic_error(larch: Larch, token: Token | undefined, error: string): void {
    larch.errors.push({
        first: token ?? fallback_token(),
        last: null,
        error,
        phase: 'semantic',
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
