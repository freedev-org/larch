import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const project_root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const binary = path.join(project_root, 'dist', 'bin.js')

function create_project() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'larch-cli-test-'))
    return {
        directory,
        write(relative_path, source) {
            const target = path.join(directory, relative_path)
            fs.mkdirSync(path.dirname(target), { recursive: true })
            fs.writeFileSync(target, source, 'utf8')
            return target
        },
        cleanup() {
            fs.rmSync(directory, { recursive: true, force: true })
        },
    }
}

function run_cli(args, cwd, extra_env = {}) {
    const env = { ...process.env, ...extra_env }
    delete env.NO_COLOR
    delete env.FORCE_COLOR

    return spawnSync(process.execPath, [binary, ...args], {
        cwd,
        env,
        encoding: 'utf8',
    })
}

test('prints concise help with author, license, and repository metadata', () => {
    const result = run_cli(['--help'], project_root)
    assert.equal(result.status, 0)
    assert.match(result.stdout, /Usage: larch \[options\] <module>/)
    assert.match(result.stdout, /Luiz Felipe Silva <silva97@freedev\.com\.br>/)
    assert.match(result.stdout, /License: MIT/)
    assert.match(result.stdout, /https:\/\/github\.com\/freedev-org\/larch/)
    assert.match(result.stdout, /--include-path PATH/)
    assert.match(result.stdout, /--doc/)
})

test('runs correctly when invoked through a Unix-style package-bin symlink', (context) => {
    if (process.platform === 'win32') {
        context.skip('npm uses command shims instead of Unix symlinks on Windows')
        return
    }

    const project = create_project()
    try {
        const bin_directory = path.join(project.directory, 'node_modules', '.bin')
        fs.mkdirSync(bin_directory, { recursive: true })
        fs.symlinkSync(binary, path.join(bin_directory, 'larch'))

        const result = spawnSync(process.execPath, [path.join(bin_directory, 'larch'), '--version'], {
            cwd: project.directory,
            encoding: 'utf8',
        })
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /^larch 0\.1\.0\s*$/)
    } finally {
        project.cleanup()
    }
})

test('prints the package version', () => {
    const result = run_cli(['--version'], project_root)
    assert.equal(result.status, 0)
    assert.match(result.stdout, /^larch 0\.1\.0\s*$/)
})


test('opens the interactive documentation browser and supports its commands', () => {
    const project = create_project()
    try {
        project.write('model.larch', [
            'doc `Rack documentation` comp Rack {',
            '  doc `Processor documentation` comp Processor { comp Cache {} }',
            '  doc trait Powered `Powered trait documentation`',
            '  trait Powered',
            '}',
            'doc type CPU `CPU type documentation`',
            'type CPU {}',
            'doc trait External `External trait documentation`',
            'comp Controller : CPU { trait Powered }',
        ].join('\n'))

        const commands = [
            'list-traits',
            'lc',
            'lty',
            'trait External',
            'c Rack.Processor',
            'ty CPU',
            'rt Powered',
            'rty CPU',
            'tree Rack.Processor',
            'exit',
            '',
        ].join('\n')

        const result = spawnSync(process.execPath, [binary, '--doc', '--no-color', 'model.larch'], {
            cwd: project.directory,
            input: commands,
            encoding: 'utf8',
        })

        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /declared traits[\s\S]*External[\s\S]*Powered/)
        assert.match(result.stdout, /declared components[\s\S]*Controller[\s\S]*Rack[\s\S]*Rack\.Processor/)
        assert.match(result.stdout, /declared types[\s\S]*CPU/)
        assert.match(result.stdout, /External trait documentation/)
        assert.match(result.stdout, /Processor documentation/)
        assert.match(result.stdout, /CPU type documentation/)
        assert.match(result.stdout, /Declared at: model\.larch:2:38/)
        assert.match(result.stdout, /Declared at: model\.larch:7:6/)
        assert.match(result.stdout, /Rack\s+model\.larch:4:9/)
        assert.match(result.stdout, /Controller\s+model\.larch:9:31/)
        assert.match(result.stdout, /doc trait Powered\s+model\.larch:3:13/)
        assert.match(result.stdout, /Controller\s+model\.larch:9:19/)
        assert.match(result.stdout, /doc type CPU\s+model\.larch:6:10/)
        const tree_output = result.stdout.split('component tree: Rack.Processor')[1]?.split('Leaving documentation browser')[0] ?? ''
        assert.match(tree_output, /^\nProcessor/m)
        assert.match(tree_output, /└── Cache/)
        assert.doesNotMatch(tree_output, /^Rack(?:\s|$)/m)
        assert.match(result.stdout, /Leaving documentation browser/)
        assert.doesNotMatch(result.stdout, /\u001b\[/)
    } finally {
        project.cleanup()
    }
})



test('documentation reference locations point to the documented identifier token', () => {
    const project = create_project()
    try {
        project.write('implicit.larch', [
            'comp Engine {',
            '  doc `Durability documentation`',
            '  trait Durable',
            '}',
            'doc `Voltage documentation`',
            'type Voltage {}',
        ].join('\n'))

        const result = spawnSync(process.execPath, [binary, '--doc', '--no-color', 'implicit.larch'], {
            cwd: project.directory,
            input: 'rt Durable\nrty Voltage\nexit\n',
            encoding: 'utf8',
        })

        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /Engine\s+implicit\.larch:3:9/)
        assert.match(result.stdout, /doc trait Durable\s+implicit\.larch:3:9/)
        assert.match(result.stdout, /doc type Voltage\s+implicit\.larch:6:6/)
    } finally {
        project.cleanup()
    }
})

test('tree requires a full component name and prints only that component subtree', () => {
    const project = create_project()
    try {
        project.write('model.larch', [
            'comp Rack {',
            '  comp Processor {',
            '    comp Cache {}',
            '  }',
            '  comp Fan {}',
            '}',
            'comp Controller {}',
        ].join('\n'))

        const result = spawnSync(process.execPath, [binary, '--doc', '--no-color', 'model.larch'], {
            cwd: project.directory,
            input: 'tree Rack.Processor\ntree\nexit\n',
            encoding: 'utf8',
        })

        assert.equal(result.status, 0, result.stderr)
        const tree_output = result.stdout.split('component tree: Rack.Processor')[1]?.split('Usage: tree')[0] ?? ''
        assert.match(tree_output, /^\nProcessor/m)
        assert.match(tree_output, /└── Cache/)
        assert.doesNotMatch(tree_output, /\bRack\b|\bFan\b|\bController\b/)
        assert.match(result.stdout, /Usage: tree <full\.component\.name>/)
    } finally {
        project.cleanup()
    }
})

test('documentation help aligns command descriptions and wraps at 80 columns', () => {
    const project = create_project()
    try {
        project.write('model.larch', 'comp Rack {}')
        const result = spawnSync(process.execPath, [binary, '--doc', '--no-color', 'model.larch'], {
            cwd: project.directory,
            input: 'help\nexit\n',
            encoding: 'utf8',
        })

        assert.equal(result.status, 0, result.stderr)
        const lines = result.stdout.split('Commands:\n')[1].split('\n\nPress TAB')[0].split('\n')
        const command_lines = lines.filter((line) => /^  (?:help|list-|trait \||comp \||type \||ref-|tree |exit)/.test(line))
        assert.ok(command_lines.length >= 10)
        const description_columns = command_lines.map((line) => {
            const description = line.match(/(?:Show this help|List all declared|Show documentation|Show every|Print the hierarchy|Leave the documentation)/)
            assert.ok(description, `missing command description in: ${line}`)
            return description.index
        })
        assert.ok(description_columns.every((column) => column === description_columns[0]))
        assert.ok(lines.every((line) => line.length <= 80), 'help line exceeds 80 columns')
        assert.ok(lines.some((line) => line.startsWith(' '.repeat(description_columns[0]) + 'source line.')))
    } finally {
        project.cleanup()
    }
})

test('enables colors in the documentation browser by default', () => {
    const project = create_project()
    try {
        project.write('model.larch', 'comp Rack {}')
        const result = spawnSync(process.execPath, [binary, '--doc', 'model.larch'], {
            cwd: project.directory,
            input: 'exit\n',
            encoding: 'utf8',
        })
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /\u001b\[/)
    } finally {
        project.cleanup()
    }
})

test('accepts a valid architecture file and supports quiet mode', () => {
    const project = create_project()
    try {
        project.write('system.larch', `
            comp compute-rack {
                req powered
                comp processor { trait powered }
            }
        `)

        const result = run_cli(['--quiet', 'system.larch'], project.directory)
        assert.equal(result.status, 0, result.stderr)
        assert.equal(result.stdout, '')
        assert.equal(result.stderr, '')
    } finally {
        project.cleanup()
    }
})

test('compiles and interprets a module containing full-line and trailing comments', () => {
    const project = create_project()
    try {
        project.write('comments.larch', [
            '# Top-level note: this must not become a token.',
            'comp compute-rack { # inline comment',
            '  req powered # the child must provide this trait',
            '  comp processor { trait powered } # valid child',
            '}',
            '# comment at end of file',
        ].join('\n'))

        const result = run_cli(['--quiet', 'comments.larch'], project.directory)
        assert.equal(result.status, 0, result.stderr)
        assert.equal(result.stdout, '')
        assert.equal(result.stderr, '')
    } finally {
        project.cleanup()
    }
})

test('reports every semantic error, source excerpts, and the error count as exit status', () => {
    const project = create_project()
    try {
        project.write('main.larch', [
            'comp compute-rack {',
            '  req powered',
            '  comp processor {}',
            '  comp storage-array {}',
            '}',
        ].join('\n'))

        const result = run_cli(['--no-color', 'main.larch'], project.directory)
        assert.equal(result.status, 2)
        assert.match(result.stderr, /main\.larch:3:8: Component/)
        assert.match(result.stderr, /3 \|   comp processor \{\}/)
        assert.match(result.stderr, /4 \|   comp storage-array \{\}/)
        assert.match(result.stderr, /2 errors found\./)
        assert.doesNotMatch(result.stderr, /\u001b\[/)
    } finally {
        project.cleanup()
    }
})

test('enables colored diagnostics by default and disables them with -C', () => {
    const project = create_project()
    try {
        project.write('main.larch', 'comp rack { req powered comp processor {} }')

        const colored = run_cli(['main.larch'], project.directory)
        assert.equal(colored.status, 1)
        assert.match(colored.stderr, /\u001b\[/)

        const plain = run_cli(['-C', 'main.larch'], project.directory)
        assert.equal(plain.status, 1)
        assert.doesNotMatch(plain.stderr, /\u001b\[/)
    } finally {
        project.cleanup()
    }
})

test('resolves imported modules using a repeated -I/--include-path option', () => {
    const project = create_project()
    try {
        const include_path = path.join(project.directory, 'library')
        fs.mkdirSync(path.join(include_path, 'shared'), { recursive: true })
        fs.writeFileSync(
            path.join(include_path, 'shared', 'types.larch'),
            'type Electrical { req powered }',
            'utf8',
        )
        project.write('main.larch', [
            'import shared.types',
            'comp controller : Electrical { trait powered }',
        ].join('\n'))

        const result = run_cli(['-I', include_path, '--include-path', include_path, 'main.larch'], project.directory)
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /No errors found/)
    } finally {
        project.cleanup()
    }
})

test('accepts dotted module names as the entry point', () => {
    const project = create_project()
    try {
        project.write('architecture/network/main.larch', 'comp network-fabric {}')
        const result = run_cli(['--quiet', 'architecture.network.main'], project.directory)
        assert.equal(result.status, 0, result.stderr)
    } finally {
        project.cleanup()
    }
})

test('verbose mode describes the compilation and semantic stages', () => {
    const project = create_project()
    try {
        project.write('main.larch', 'comp network-fabric {}')
        const result = run_cli(['--verbose', 'main.larch'], project.directory)
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /Compiling main\.larch/)
        assert.match(result.stdout, /Loaded 1 module\(s\)/)
        assert.match(result.stdout, /Running semantic analysis/)
    } finally {
        project.cleanup()
    }
})

test('rejects unknown options, missing modules, and extra positional arguments', () => {
    const unknown = run_cli(['--mystery'], project_root)
    assert.equal(unknown.status, 2)
    assert.match(unknown.stderr, /Unknown option: --mystery/)

    const missing = run_cli([], project_root)
    assert.equal(missing.status, 2)
    assert.match(missing.stderr, /Missing required <module>/)

    const extra = run_cli(['one.larch', 'two.larch'], project_root)
    assert.equal(extra.status, 2)
    assert.match(extra.stderr, /Unexpected argument: two\.larch/)
})

test('prints requirement declaration locations and relevant documentation for semantic errors', () => {
    const project = create_project()
    try {
        project.write('main.larch', [
            'doc `The rack distributes electrical power.` comp rack {',
            '  doc `A stable electrical supply is required.` trait powered',
            '  trait powered',
            '  req powered',
            '  doc `The processor is the compute element.` comp processor {}',
            '}',
        ].join('\n'))

        const result = run_cli(['--no-color', 'main.larch'], project.directory)
        assert.equal(result.status, 1)
        assert.match(result.stderr, /main\.larch:5:.*Component "rack\.processor"/)
        assert.match(result.stderr, /note main\.larch:4:.*Requirement \(powered\).*declared by component "rack" here/)
        assert.match(result.stderr, /4 \|   req powered/)
        assert.match(result.stderr, /The processor is the compute element/)
        assert.match(result.stderr, /The rack distributes electrical power/)
        assert.match(result.stderr, /A stable electrical supply is required/)
    } finally {
        project.cleanup()
    }
})
