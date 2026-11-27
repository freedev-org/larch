import { Larch } from './types.js'
import { larch_lexer } from './larch/lexer.js'
import { larch_parser } from './larch/parser.js'

export function larch(name: string, source: string): Larch {
    const module: Larch = {
        name: name,
        tokens: [],
        ast: [],
        components: {},
        types: {},
        documentations: {},
        modules: {},
        errors: [],
    }

    if (!larch_lexer(module, source)) {
        return module
    }

    if (!larch_parser(module)) {
        return module
    }

    return module
}
