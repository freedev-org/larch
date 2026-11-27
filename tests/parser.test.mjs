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
        doc \`Root component documentation\` comp Root : ComputeUnit {
            trait Runnable
            req Build or Deploy
            when fast and safe or tested {
                req Log or Monitor
            }
            comp Child {
                trait SubcomponentTrait
            }
        }

        doc type ComputeUnit \`ComputeUnit type documentation\`
        type ComputeUnit {
            when configured {
                req Configured
            }
            req Typed
        }

        doc \`Storage-controller documentation\` comp StorageController : ComputeUnit {
            doc \`HighAvailability trait documentation\` trait HighAvailability
            req ErrorCorrecting or HotSwappable
            when redundant or fault-tolerant {
                req Schedulable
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
        assert.equal(root.type, 'ComputeUnit')
        assert.equal(root.parent, null)
        assert.deepEqual(root.traits, ['Runnable'])
        assert.deepEqual(root.requirements, [['Build', 'Deploy']])

        assert.deepEqual(root.conditions[0].traits, ['fast', 'safe', 'tested'])
        assert.deepEqual(root.conditions[0].operators, ['and', 'or'])
        assert.deepEqual(root.conditions[0].requirements, [['Log', 'Monitor']])

        const child = larch.components['Root.Child']
        assert.ok(child)
        assert.equal(child.parent, root)
        assert.deepEqual(child.traits, ['SubcomponentTrait'])

        const compute_unit = larch.types.ComputeUnit
        assert.ok(compute_unit)
        assert.deepEqual(compute_unit.requirements, [['Typed']])
        assert.deepEqual(compute_unit.conditions[0].traits, ['configured'])
        assert.deepEqual(compute_unit.conditions[0].requirements, [['Configured']])

        const storage_controller = larch.components.StorageController
        assert.ok(storage_controller)
        assert.equal(storage_controller.parent, null)
        assert.equal(storage_controller.type, 'ComputeUnit')
        assert.deepEqual(storage_controller.traits, ['HighAvailability'])
        assert.deepEqual(storage_controller.requirements, [['ErrorCorrecting', 'HotSwappable']])
        assert.deepEqual(storage_controller.conditions[0].traits, ['redundant', 'fault-tolerant'])
        assert.deepEqual(storage_controller.conditions[0].operators, ['or'])
        assert.deepEqual(storage_controller.conditions[0].requirements, [['Schedulable']])

        assert.equal(larch.documentations['component:Root'].content, 'Root component documentation')
        assert.equal(larch.documentations['type:ComputeUnit'].type, DocumentationType.Type)
        assert.equal(larch.documentations['type:ComputeUnit'].content, 'ComputeUnit type documentation')
        assert.equal(larch.documentations['component:StorageController'].content, 'Storage-controller documentation')
        assert.equal(larch.documentations['trait:HighAvailability'].content, 'HighAvailability trait documentation')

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
    withProject('type ComputeRack { comp ProcessorNode { trait Subcomponent } when redundant { req Ready } req Available } comp ExternalProcessor {}', (larch) => {
        assert.ok(larch.errors.some(({ error }) => /Only req and when declarations are allowed inside type bodies/.test(error)))
        assert.deepEqual(larch.types.ComputeRack.requirements, [['Available']])
        assert.deepEqual(larch.types.ComputeRack.conditions[0].requirements, [['Ready']])
        assert.equal(larch.components.ProcessorNode, undefined)
        assert.ok(larch.components.ExternalProcessor)
    })
})

test('rejects documentation declarations inside type bodies', () => {
    withProject('type Example { doc `not allowed here` }', (larch) => {
        assert.ok(larch.errors.some(({ error }) => /Only req and when declarations are allowed inside type bodies/.test(error)))
        assert.deepEqual(larch.documentations, {})
    })
})

test('supports components declared at module scope and nested in other components', () => {
    withProject('comp ComputeRack { comp ProcessorNode {} } comp ExternalProcessor {}', (larch) => {
        assert.deepEqual(larch.errors, [])
        assert.ok(larch.components.ExternalProcessor)
        assert.equal(larch.components.ExternalProcessor.parent, null)
        assert.ok(larch.components['ComputeRack.ProcessorNode'])
        assert.equal(larch.components['ComputeRack.ProcessorNode'].parent, larch.components.ComputeRack)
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
        fs.writeFileSync(path.join(directory, 'lib', 'subsystems.larch'), 'import lib.helpers comp External {}', 'utf8')
        fs.writeFileSync(path.join(directory, 'lib', 'helpers.larch'), 'import lib.subsystems comp Helper { use lib.subsystems.External }', 'utf8')
        fs.writeFileSync(path.join(directory, 'main.larch'), `
            comp DataAcquisitionSystem {
                use lib.subsystems.External
                use lib.subsystems.External
            }
            import lib.subsystems
            import lib.subsystems
        `, 'utf8')

        // Recompile after the fixture modules have been created.
        const mainPath = path.join(directory, 'main.larch')
        const imported = larch_compile(mainPath)
        assert.deepEqual(imported.errors, [])
        assert.ok(imported.modules['lib.subsystems'])
        assert.ok(imported.modules['lib.helpers'])
        assert.ok(imported.components['lib.subsystems.External'])
        assert.ok(imported.components['lib.helpers.Helper'])
        assert.equal(imported.components['lib.helpers.Helper'].declarations[0].component, imported.components['lib.subsystems.External'])
        assert.equal(imported.modules['lib.subsystems'].declarations.filter(({ type }) => type === DeclarationType.Import).length, 1)
        assert.equal(imported.modules['lib.helpers'].declarations.filter(({ type }) => type === DeclarationType.Import).length, 0)

        const acquisition_system = imported.components.DataAcquisitionSystem
        assert.equal(acquisition_system.declarations.length, 2)
        assert.ok(acquisition_system.declarations.every((declaration) => declaration.type === DeclarationType.Component))
        assert.ok(acquisition_system.declarations.every((declaration) => declaration.component === imported.components['lib.subsystems.External']))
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

test('reports invalid declarations in each syntactic scope without cascading token errors', () => {
    withProject(`
trait Outside
comp A {
    when x {
        comp Invalid {}
    }
}
`, (larch) => {
        assert.equal(larch.errors.length, 2)
        assert.ok(larch.errors.some(({ error }) => /not allowed at module scope/.test(error)))
        assert.ok(larch.errors.some(({ error }) => /Only req declarations are allowed inside when/.test(error)))
        assert.ok(larch.components.A)
        assert.equal(larch.components['A.Invalid'], undefined)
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

test('recovers from an invalid module declaration by skipping the rest of its line and body', () => {
    const source = `
com p auth {
  use lib.tokens.access_token
  use lib.tokens.refresh_token

  when low-ttl {
    req another-requirement
  }
}

comp ValidAuthentication {}
`

    withProject(source, (larch) => {
        assert.equal(larch.errors.length, 1)
        assert.match(larch.errors[0].error, /Declaration "com" is not allowed at module scope/)
        assert.ok(larch.components.ValidAuthentication)
        assert.equal(larch.components.auth, undefined)
        assert.equal(larch.components['lib.tokens.access_token'], undefined)
    })
})

test('recovers from an invalid nested component declaration and preserves following siblings', () => {
    const source = `
comp Architecture {
  com p InvalidSubsystem {
    comp MustBeSkipped {}
    when active {
      req Available
    }
  }

  comp ValidSubsystem {}
}
`

    withProject(source, (larch) => {
        assert.equal(larch.errors.length, 1)
        assert.match(larch.errors[0].error, /Only trait, req, use, when, comp and doc declarations are allowed inside component bodies/)
        assert.equal(larch.components['Architecture.InvalidSubsystem'], undefined)
        assert.equal(larch.components['Architecture.InvalidSubsystem.MustBeSkipped'], undefined)
        assert.ok(larch.components['Architecture.ValidSubsystem'])
        assert.deepEqual(larch.components.Architecture.declarations.map(({ name }) => name), ['ValidSubsystem'])
    })
})

test('recovers when an invalid declaration body starts on the following line', () => {
    const source = `
com p invalid
{
  comp HiddenSubsystem {}
  when active {
    req Available
  }
}

comp VisibleSubsystem {}
`

    withProject(source, (larch) => {
        assert.equal(larch.errors.length, 1)
        assert.ok(larch.components.VisibleSubsystem)
        assert.equal(larch.components.HiddenSubsystem, undefined)
    })
})

test('skips only the invalid line when no body follows', () => {
    withProject('garbage tokens on this line\ncomp NextDeclaration {}', (larch) => {
        assert.equal(larch.errors.length, 1)
        assert.match(larch.errors[0].error, /Declaration "garbage" is not allowed at module scope/)
        assert.ok(larch.components.NextDeclaration)
    })
})
