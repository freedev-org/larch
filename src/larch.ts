import { Larch, LarchConfig, Module } from './types.js'
import { larch_lexer } from './larch/lexer.js'
import { larch_parser } from './larch/parser.js'
import * as rbuf from './rbuf.js'

export function larch_compile(path: string, config?: LarchConfig): Larch {
    const larch: Larch = {
        config: config || {
            include_paths: [],
        },
        components: {},
        types: {},
        documentations: {},
        modules: {},
        errors: [],
    }

    const file = rbuf.open(path)

    const main_module: Module = {
        name: '<main>',
        path,
        file,
        tokens: [],
        declarations: [],
    }

    // Keep the main module's declaration tree available alongside imports.
    larch.modules[main_module.name] = main_module

    try {
        if (!larch_lexer(larch, main_module)) {
            return larch
        }

        larch_parser(larch, main_module)

        return larch
    } finally {
        rbuf.close(file)
    }
}

export { larch_run } from './larch/run.js'
