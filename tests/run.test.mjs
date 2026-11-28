import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { larch_compile, larch_run } from '../dist/larch.js'

function withProject(source, callback, config = { include_paths: [] }) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'larch-run-test-'))
    const mainPath = path.join(directory, 'main.larch')
    fs.writeFileSync(mainPath, source, 'utf8')

    const previousDirectory = process.cwd()
    process.chdir(directory)

    try {
        const larch = larch_compile(mainPath, config)
        assert.deepEqual(larch.errors, [], 'the fixture must compile before semantic execution')
        return callback(larch, directory)
    } finally {
        process.chdir(previousDirectory)
        fs.rmSync(directory, { recursive: true, force: true })
    }
}

function semantic_errors(larch) {
    return larch.errors.filter(({ phase }) => phase === 'semantic')
}

test('applies component requirements to descendants and cascades them through the hierarchy', () => {
    withProject(`
        comp compute-rack {
            req powered or solar-powered
            req shock-resistant

            comp processor {
                trait powered
                req cache-coherent

                comp l2-cache {
                    trait shock-resistant
                    trait cache-coherent
                }
            }

            comp storage-array {
                trait solar-powered
                trait shock-resistant
            }
        }
    `, (larch) => {
        assert.equal(larch_run(larch), false)
        const errors = semantic_errors(larch)

        assert.equal(errors.length, 2)
        assert.match(errors[0].error, /compute-rack\.processor/)
        assert.match(errors[0].error, /shock-resistant/)
        assert.match(errors[1].error, /compute-rack\.processor\.l2-cache/)
        assert.match(errors[1].error, /powered or solar-powered/)
        assert.ok(!errors.some(({ error }) => /storage-array/.test(error)))
    })
})

test('component requirements flow only to descendants, never back to their owner', () => {
    withProject(`
        comp computing-system {
            req powered
            comp processor {
                trait powered
                req cache-coherent
                comp l2-cache {
                    trait powered
                    trait cache-coherent
                }
            }
        }
    `, (larch) => {
        // Neither the system nor the processor needs to provide its own reqs.
        // The L2 cache, as a descendant, must provide both inherited traits.
        assert.equal(larch_run(larch), true)
        assert.deepEqual(semantic_errors(larch), [])
    })

    withProject(`
        comp computing-system {
            comp processor {
                req cache-coherent
            }
        }
    `, (larch) => {
        // A req with no descendants is a constraint declaration, not a
        // self-requirement on the component that declares it.
        assert.equal(larch_run(larch), true)
        assert.deepEqual(semantic_errors(larch), [])
    })
})

test('treats traits joined with OR as alternative ways to satisfy one requirement', () => {
    withProject(`
        comp control-bus {
            req spi or i2c or uart
            comp controller {
                trait i2c
            }
            comp telemetry-unit {
                trait uart
            }
        }
    `, (larch) => {
        assert.equal(larch_run(larch), true)
        assert.deepEqual(semantic_errors(larch), [])
    })
})

test('validates type requirements and gives AND higher precedence than OR', () => {
    withProject(`
        type compute-unit {
            req executable
            when multiprocessor or ecc and vectorized {
                req schedulable
            }
        }

        comp processor-a : compute-unit {
            trait executable
            trait multiprocessor
        }

        comp processor-b : compute-unit {
            trait executable
            trait vectorized
            trait schedulable
        }

        comp processor-c : compute-unit {
            trait executable
            trait vectorized
        }

        comp processor-d : compute-unit {
            trait multiprocessor
            trait ecc
            trait schedulable
        }
    `, (larch) => {
        assert.equal(larch_run(larch), false)
        const errors = semantic_errors(larch)
        assert.equal(errors.length, 2)
        assert.match(errors[0].error, /processor-a/)
        assert.match(errors[0].error, /schedulable/)
        assert.match(errors[1].error, /processor-d/)
        assert.match(errors[1].error, /executable/)
        assert.ok(!errors.some(({ error }) => /processor-b|processor-c/.test(error)))
    })
})

test('type requirements validate only the component using the type, never its children', () => {
    withProject(`
        type SomeType {
            req interface-ready
        }

        comp a : SomeType {
            trait interface-ready
            comp b {}
        }
    `, (larch) => {
        // The type requirement is satisfied by a. It must not be inherited
        // by b, which has no such trait and does not use SomeType.
        assert.equal(larch_run(larch), true)
        assert.deepEqual(semantic_errors(larch), [])
    })

    withProject(`
        type SomeType {
            req interface-ready
        }

        comp a : SomeType {
            comp b {
                trait interface-ready
            }
        }
    `, (larch) => {
        // Type requirements are still checked on a itself. The fact that b
        // provides the trait does not satisfy a's requirement, and a's type
        // requirement does not cause an additional error on b.
        assert.equal(larch_run(larch), false)
        const errors = semantic_errors(larch)
        assert.equal(errors.length, 1)
        assert.match(errors[0].error, /Component "a".*interface-ready/)
        assert.ok(!errors.some(({ error }) => /a\.b/.test(error)))
    })
})

test('type-level when requirements are also local to the component using the type', () => {
    withProject(`
        type SomeType {
            when hardware-accelerated {
                req active-cooling
            }
        }

        comp a : SomeType {
            trait hardware-accelerated
            trait active-cooling
            comp b {
                trait hardware-accelerated
            }
        }
    `, (larch) => {
        // The type's condition is evaluated against a, and its requirement
        // is not passed down to b even though b has the trigger trait.
        assert.equal(larch_run(larch), true)
        assert.deepEqual(semantic_errors(larch), [])
    })

    withProject(`
        type SomeType {
            when hardware-accelerated {
                req active-cooling
            }
        }

        comp a : SomeType {
            trait hardware-accelerated
            comp b {
                trait hardware-accelerated
            }
        }
    `, (larch) => {
        // The condition applies to a only. Its missing requirement must not
        // be duplicated as an inherited failure on b.
        assert.equal(larch_run(larch), false)
        const errors = semantic_errors(larch)
        assert.equal(errors.length, 1)
        assert.match(errors[0].error, /Component "a".*active-cooling/)
        assert.ok(!errors.some(({ error }) => /a\.b/.test(error)))
    })
})

test('applies component when conditions to matching descendants, not to their owner', () => {
    withProject(`
        comp accelerator-subsystem {
            trait hardware-accelerated
            when hardware-accelerated or low-latency {
                req active-cooling
            }
            comp gpu {
                trait general-purpose
            }
        }
    `, (larch) => {
        // The condition belongs to accelerator-subsystem, but is evaluated
        // against its child. The parent must not be required to cool itself.
        assert.equal(larch_run(larch), true)
        assert.deepEqual(semantic_errors(larch), [])
    })

    withProject(`
        comp accelerator-subsystem {
            when hardware-accelerated or low-latency {
                req active-cooling
            }
            comp gpu {
                trait hardware-accelerated
            }
            comp general-purpose-unit {
                trait general-purpose
            }
        }
    `, (larch) => {
        assert.equal(larch_run(larch), false)
        const errors = semantic_errors(larch)
        assert.equal(errors.length, 1)
        assert.match(errors[0].error, /accelerator-subsystem\.gpu/)
        assert.match(errors[0].error, /active-cooling/)
        assert.ok(!errors.some(({ error }) => /general-purpose-unit/.test(error)))
    })
})

test('inherits component when conditions through nested descendants and evaluates each one independently', () => {
    withProject(`
        comp token-service {
            when low-ttl {
                req expiration-date
            }
            comp token-pool {
                trait low-ttl
                trait expiration-date
                comp access-token {
                    trait low-ttl
                }
                comp refresh-token {
                    trait durable
                }
            }
        }
    `, (larch) => {
        assert.equal(larch_run(larch), false)
        const errors = semantic_errors(larch)
        assert.equal(errors.length, 1)
        assert.match(errors[0].error, /token-service\.token-pool\.access-token/)
        assert.match(errors[0].error, /expiration-date/)
        assert.ok(!errors.some(({ error }) => /refresh-token/.test(error)))
    })
})

test('applies a parent when condition to imported components referenced with use', () => {
    withProject('', (initial, directory) => {
        fs.mkdirSync(path.join(directory, 'lib'), { recursive: true })
        fs.writeFileSync(path.join(directory, 'lib', 'tokens.larch'), `
            doc trait expiration-date ` + '`Date when a token will expires`' + `
            doc trait low-ttl ` + '`A token with a low time to live (TTL)`' + `
            doc trait token-invalidation ` + '`A token with an invalidation system`' + `

            doc ` + '`Token architecture`' + `
            type Token {
                req expiration-date
                req token-invalidation or low-ttl
            }

            comp access_token: Token {
                trait expiration-date
                trait low-ttl
            }

            comp refresh_token: Token {
                trait expiration-date
                trait token-invalidation
            }
        `, 'utf8')

        fs.writeFileSync(path.join(directory, 'main.larch'), `
            import lib.tokens

            doc ` + '`A nice component`' + `
            comp auth {
                when low-ttl {
                    req another-requirement
                }

                use lib.tokens.access_token
                use lib.tokens.refresh_token
            }
        `, 'utf8')

        const larch = larch_compile(path.join(directory, 'main.larch'))
        assert.deepEqual(larch.errors, [], 'the example must compile before semantic execution')

        assert.equal(larch_run(larch), false)
        const errors = semantic_errors(larch)
        assert.equal(errors.length, 1)
        assert.match(errors[0].error, /auth\.access_token/)
        assert.match(errors[0].error, /another-requirement/)
        assert.ok(!errors.some(({ error }) => /refresh_token/.test(error)))

        const requirement_note = errors[0].notes.find(({ token }) => token?.lexeme === 'req')
        assert.ok(requirement_note, 'the error should point to the req inside the inherited when')
        assert.equal(requirement_note.token.file, path.join(directory, 'main.larch'))
    })
})

test('applies a parent when condition to nested components just like components referenced with use', () => {
    withProject(`
        comp auth {
            when low-ttl {
                req another-requirement
            }
            comp access_token {
                trait low-ttl
            }
            comp refresh_token {
                trait long-ttl
            }
        }
    `, (larch) => {
        assert.equal(larch_run(larch), false)
        const errors = semantic_errors(larch)
        assert.equal(errors.length, 1)
        assert.match(errors[0].error, /auth\.access_token/)
        assert.match(errors[0].error, /another-requirement/)
        assert.ok(!errors.some(({ error }) => /refresh_token/.test(error)))
    })
})

test('continues semantic analysis and reports every component with missing traits', () => {
    withProject(`
        comp network-fabric {
            req connected
            comp router-a {}
            comp router-b {
                trait connected
            }
            comp router-c {}
            comp switch-d {}
        }
    `, (larch) => {
        assert.equal(larch_run(larch), false)
        const errors = semantic_errors(larch)
        assert.equal(errors.length, 3)
        assert.ok(errors.some(({ error }) => /router-a/.test(error)))
        assert.ok(errors.some(({ error }) => /router-c/.test(error)))
        assert.ok(errors.some(({ error }) => /switch-d/.test(error)))
        assert.ok(!errors.some(({ error }) => /router-b/.test(error)))
    })
})

test('reports a component whose declared type does not exist', () => {
    withProject('comp unknown-device : MissingType {}', (larch) => {
        assert.equal(larch_run(larch), false)
        assert.equal(semantic_errors(larch).length, 1)
        assert.match(semantic_errors(larch)[0].error, /Type "MissingType".*was not declared/)
    })
})

test('resolves and validates a type imported by a component module', () => {
    withProject('', (initial, directory) => {
        fs.mkdirSync(path.join(directory, 'hardware'), { recursive: true })
        fs.writeFileSync(
            path.join(directory, 'hardware', 'types.larch'),
            'type ProcessingElement { req executable }',
            'utf8',
        )
        fs.writeFileSync(
            path.join(directory, 'hardware', 'devices.larch'),
            'import hardware.types comp dsp : ProcessingElement { trait executable }',
            'utf8',
        )
        fs.writeFileSync(path.join(directory, 'main.larch'), 'import hardware.devices', 'utf8')

        const larch = larch_compile(path.join(directory, 'main.larch'))
        assert.deepEqual(larch.errors, [])
        assert.equal(larch_run(larch), true)
        assert.deepEqual(semantic_errors(larch), [])
    })
})

test('applies inherited requirements to components referenced with use', () => {
    withProject(`
        comp SharedProcessor {
            trait executable
        }

        comp compute-cluster {
            req executable
            use SharedProcessor
        }
    `, (larch) => {
        assert.equal(larch_run(larch), true)
        assert.deepEqual(semantic_errors(larch), [])
    })

    withProject(`
        comp SharedProcessor {}
        comp compute-cluster {
            req executable
            use SharedProcessor
        }
    `, (larch) => {
        assert.equal(larch_run(larch), false)
        assert.ok(semantic_errors(larch).some(({ error }) => /compute-cluster\.SharedProcessor/.test(error)))
    })
})

test('reports cyclic component composition instead of recursing indefinitely', () => {
    withProject('comp subsystem-a { use subsystem-b } comp subsystem-b { use subsystem-a }', (larch) => {
        assert.equal(larch_run(larch), false)
        assert.equal(semantic_errors(larch).length, 1)
        assert.match(semantic_errors(larch)[0].error, /Cyclic component composition detected/)
    })
})

test('replaces previous semantic diagnostics when the same model is run again', () => {
    withProject('comp network-card {} comp network { req connected use network-card }', (larch) => {
        assert.equal(larch_run(larch), false)
        const first_run_errors = semantic_errors(larch)
        assert.equal(first_run_errors.length, 1)

        assert.equal(larch_run(larch), false)
        assert.equal(semantic_errors(larch).length, 1)
    })
})

test('points to the declaring req and includes component and trait documentation', () => {
    const source = [
        'doc `The rack distributes electrical power.` comp rack {',
        '  doc `A powered unit has a stable electrical supply.` trait powered',
        '  trait powered',
        '  req powered',
        '  doc `The processor is the compute element.` comp processor {}',
        '}',
    ].join('\n')

    withProject(source, (larch) => {
        assert.equal(larch_run(larch), false)
        const [error] = semantic_errors(larch)
        assert.match(error.error, /rack\.processor.*powered/)

        const requirement_note = error.notes.find(({ token }) => token)
        assert.ok(requirement_note)
        assert.equal(requirement_note.token.lexeme, 'req')
        assert.equal(requirement_note.token.line, 4)
        assert.match(requirement_note.message, /Requirement \(powered\).*declared by component "rack" here/)

        assert.ok(error.notes.some(({ message }) => /The processor is the compute element/.test(message)))
        assert.ok(error.notes.some(({ message }) => /The rack distributes electrical power/.test(message)))
        assert.ok(error.notes.some(({ message }) => /A powered unit has a stable electrical supply/.test(message)))
    })
})

test('points to requirements declared inside when and type bodies', () => {
    const source = [
        'doc `Compute-unit architecture.` type ComputeUnit {',
        '  req schedulable',
        '  when hardware-accelerated {',
        '    req cooled',
        '  }',
        '}',
        'doc `Processor implementation.` comp processor : ComputeUnit {',
        '  trait hardware-accelerated',
        '}',
    ].join('\n')

    withProject(source, (larch) => {
        assert.equal(larch_run(larch), false)
        const [error] = semantic_errors(larch)
        assert.match(error.error, /processor.*schedulable.*cooled/)

        const requirement_notes = error.notes.filter(({ token }) => token)
        assert.deepEqual(requirement_notes.map(({ token }) => token.line).sort(), [2, 4])
        assert.ok(requirement_notes.some(({ message }) => /declared by type "ComputeUnit"/.test(message)))
        assert.ok(error.notes.some(({ message }) => /Compute-unit architecture/.test(message)))
        assert.ok(error.notes.some(({ message }) => /Processor implementation/.test(message)))
    })
})
