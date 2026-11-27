import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { larch_compile } from '../dist/larch.js'
import { DeclarationType, DocumentationType } from '../dist/types.js'

function withProject(source, callback, config = { include_paths: [] }) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'larch-parser-test-'))
    const mainPath = path.join(directory, 'main.larch')
    fs.writeFileSync(mainPath, source, 'utf8')

    const previousDirectory = process.cwd()
    process.chdir(directory)

    try {
        const result = larch_compile(mainPath, config)
        return callback(result, directory)
    } finally {
        process.chdir(previousDirectory)
        fs.rmSync(directory, { recursive: true, force: true })
    }
}

test('parses types, components, traits, requirements and nested conditions', () => {
    const source = `
        doc \`Root component documentation\` comp Root : Widget {
            trait Runnable
            req Build or Deploy
            when fast and safe or tested {
                req Log or Monitor
            }
            comp Child {
                trait NestedTrait
            }
        }

        doc type Widget \`Widget type documentation\`
        type Widget {
            when configured {
                req Configured
            }
            req Typed
        }

        doc \`Button documentation\` comp Button : Widget {
            doc \`Click trait documentation\` trait Click
            req Accessible or Focusable
            when enabled or visible {
                req Renderable
            }
        }
    `

    withProject(source, (larch) => {
        assert.deepEqual(larch.errors, [])
        assert.ok(larch.modules['<main>'])
        assert.equal(larch.modules['<main>'].declarations.length, 6)

        const root = larch.components.Root
        assert.ok(root)
        assert.equal(root.name, 'Root')
        assert.equal(root.type, 'Widget')
        assert.equal(root.parent, null)
        assert.deepEqual(root.traits, ['Runnable'])
        assert.deepEqual(root.requirements, [['Build', 'Deploy'], ['Log', 'Monitor']])

        assert.deepEqual(root.conditions[0].traits, ['fast', 'safe', 'tested'])
        assert.deepEqual(root.conditions[0].operators, ['and', 'or'])
        assert.deepEqual(root.conditions[0].requirements, [['Log', 'Monitor']])

        const child = larch.components['Root.Child']
        assert.ok(child)
        assert.equal(child.parent, root)
        assert.deepEqual(child.traits, ['NestedTrait'])

        const widget = larch.types.Widget
        assert.ok(widget)
        assert.deepEqual(widget.requirements, [['Configured'], ['Typed']])
        assert.deepEqual(widget.conditions[0].traits, ['configured'])
        assert.deepEqual(widget.conditions[0].requirements, [['Configured']])

        const button = larch.components.Button
        assert.ok(button)
        assert.equal(button.parent, null)
        assert.equal(button.type, 'Widget')
        assert.deepEqual(button.traits, ['Click'])
        assert.deepEqual(button.requirements, [['Accessible', 'Focusable'], ['Renderable']])
        assert.deepEqual(button.conditions[0].traits, ['enabled', 'visible'])
        assert.deepEqual(button.conditions[0].operators, ['or'])
        assert.deepEqual(button.conditions[0].requirements, [['Renderable']])

        assert.equal(larch.documentations['component:Root'].content, 'Root component documentation')
        assert.equal(larch.documentations['type:Widget'].type, DocumentationType.Type)
        assert.equal(larch.documentations['type:Widget'].content, 'Widget type documentation')
        assert.equal(larch.documentations['component:Button'].content, 'Button documentation')
        assert.equal(larch.documentations['trait:Click'].content, 'Click trait documentation')

        assert.deepEqual(root.declarations.map(({ type }) => type), [
            DeclarationType.Trait,
            DeclarationType.Requirement,
            DeclarationType.When,
            DeclarationType.Component,
        ])
        assert.equal(root.declarations[3].component, child)
        assert.equal(root.declarations[2].children[0].type, DeclarationType.Requirement)
    })
})

test('allows only req and when declarations inside type bodies', () => {
    withProject('type Container { comp Item { trait Nested } when enabled { req Ready } req Available } comp Standalone {}', (larch) => {
        assert.ok(larch.errors.some(({ error }) => /Only req and when declarations are allowed inside type bodies/.test(error)))
        assert.deepEqual(larch.types.Container.requirements, [['Ready'], ['Available']])
        assert.deepEqual(larch.types.Container.conditions[0].requirements, [['Ready']])
        assert.equal(larch.components.Item, undefined)
        assert.ok(larch.components.Standalone)
    })
})

test('rejects documentation declarations inside type bodies', () => {
    withProject('type Example { doc `not allowed here` }', (larch) => {
        assert.ok(larch.errors.some(({ error }) => /Only req and when declarations are allowed inside type bodies/.test(error)))
        assert.deepEqual(larch.documentations, {})
    })
})

test('supports components declared at module scope and nested in other components', () => {
    withProject('comp Container { comp Item {} } comp Standalone {}', (larch) => {
        assert.deepEqual(larch.errors, [])
        assert.ok(larch.components.Standalone)
        assert.equal(larch.components.Standalone.parent, null)
        assert.ok(larch.components['Container.Item'])
        assert.equal(larch.components['Container.Item'].parent, larch.components.Container)
    })
})

test('attaches documentation without an explicit target to the next declaration', () => {
    withProject('doc `Type docs` type Example {} doc `Component docs` comp ExampleComp {}', (larch) => {
        assert.deepEqual(larch.errors, [])
        assert.equal(larch.documentations['type:Example'].content, 'Type docs')
        assert.equal(larch.documentations['component:ExampleComp'].content, 'Component docs')
    })
})

test('reports documentation without a valid following declaration', () => {
    withProject('doc `orphan documentation`', (larch) => {
        assert.ok(larch.errors.length > 0)
        assert.match(larch.errors[0].error, /must be followed by comp, type or trait/)
    })
})

test('resolves local use as a component declaration reference, not a use declaration', () => {
    withProject('comp Shared {} comp Consumer { use Shared }', (larch) => {
        assert.deepEqual(larch.errors, [])
        const consumer = larch.components.Consumer
        assert.equal(consumer.declarations.length, 1)
        assert.equal(consumer.declarations[0].type, DeclarationType.Component)
        assert.equal(consumer.declarations[0].component, larch.components.Shared)
        assert.notEqual(consumer.declarations[0].type, DeclarationType.Use)
    })
})

test('resolves local use declarations even when the target component appears later', () => {
    withProject('comp Consumer { use DeclaredLater } comp DeclaredLater {}', (larch) => {
        assert.deepEqual(larch.errors, [])
        const reference = larch.components.Consumer.declarations[0]
        assert.equal(reference.component, larch.components.DeclaredLater)
        assert.deepEqual(reference.children, larch.components.DeclaredLater.declarations)
    })
})

test('loads imported modules recursively and imports a module only once', () => {
    withProject('', (larch, directory) => {
        fs.mkdirSync(path.join(directory, 'lib'), { recursive: true })
        fs.writeFileSync(path.join(directory, 'lib', 'widgets.larch'), 'import lib.helpers comp External {}', 'utf8')
        fs.writeFileSync(path.join(directory, 'lib', 'helpers.larch'), 'import lib.widgets comp Helper { use lib.widgets.External }', 'utf8')
        fs.writeFileSync(path.join(directory, 'main.larch'), `
            comp App {
                use lib.widgets.External
                use lib.widgets.External
            }
            import lib.widgets
            import lib.widgets
        `, 'utf8')

        // Recompile after the fixture modules have been created.
        const mainPath = path.join(directory, 'main.larch')
        const imported = larch_compile(mainPath)
        assert.deepEqual(imported.errors, [])
        assert.ok(imported.modules['lib.widgets'])
        assert.ok(imported.modules['lib.helpers'])
        assert.ok(imported.components['lib.widgets.External'])
        assert.ok(imported.components['lib.helpers.Helper'])
        assert.equal(imported.components['lib.helpers.Helper'].declarations[0].component, imported.components['lib.widgets.External'])
        assert.equal(imported.modules['lib.widgets'].declarations.filter(({ type }) => type === DeclarationType.Import).length, 1)
        assert.equal(imported.modules['lib.helpers'].declarations.filter(({ type }) => type === DeclarationType.Import).length, 0)

        const app = imported.components.App
        assert.equal(app.declarations.length, 2)
        assert.ok(app.declarations.every((declaration) => declaration.type === DeclarationType.Component))
        assert.ok(app.declarations.every((declaration) => declaration.component === imported.components['lib.widgets.External']))
        assert.equal(Object.keys(imported.modules).length, 3)
        assert.ok(imported.modules['<main>'])
    })
})

test('searches include_paths after the current directory', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'larch-parser-include-'))
    const workingDirectory = path.join(directory, 'work')
    const includeDirectory = path.join(directory, 'includes')
    fs.mkdirSync(workingDirectory, { recursive: true })
    fs.mkdirSync(path.join(includeDirectory, 'shared'), { recursive: true })
    fs.writeFileSync(path.join(includeDirectory, 'shared', 'library.larch'), 'comp FromInclude {}', 'utf8')
    const mainPath = path.join(workingDirectory, 'main.larch')
    fs.writeFileSync(mainPath, 'import shared.library', 'utf8')

    const previousDirectory = process.cwd()
    process.chdir(workingDirectory)
    try {
        const larch = larch_compile(mainPath, { include_paths: [includeDirectory] })
        assert.deepEqual(larch.errors, [])
        assert.ok(larch.components['shared.library.FromInclude'])
    } finally {
        process.chdir(previousDirectory)
        fs.rmSync(directory, { recursive: true, force: true })
    }
})

test('rejects declarations that are invalid in the current syntactic scope', () => {
    withProject('trait Outside comp A { when x { comp Invalid {} } }', (larch) => {
        assert.ok(larch.errors.length >= 3)
        assert.ok(larch.errors.some(({ error }) => /not allowed at module scope/.test(error)))
        assert.ok(larch.errors.some(({ error }) => /Only req declarations are allowed inside when/.test(error)))
    })
})

test('reports malformed declarations and unresolved modules or components', () => {
    withProject('import missing.module comp Broken { use missing_component }', (larch) => {
        assert.ok(larch.errors.some(({ error }) => /Module "missing\.module" was not found/.test(error)))
        assert.ok(larch.errors.some(({ error }) => /Component "missing_component" could not be resolved/.test(error)))
    })

    withProject('comp Broken : { }', (larch) => {
        assert.ok(larch.errors.some(({ error }) => /Expected a component type/.test(error)))
    })
})
