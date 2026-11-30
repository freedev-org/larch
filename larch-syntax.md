# Larch's Wirth Syntax Notation (WSN)

```wsn
LARCH_PROGRAM = { ROOT_DECLARATION } .

ROOT_DECLARATION = COMPONENT_DECL
    | TYPE_DECL
    | DOC_DECL
    | IMPORT_DECL .

LETTER = "a" ... "z" | "A" ... "Z" .
DIGIT = "0" ... "9" .
IDENTIFIER = { LETTER | DIGIT | "_" | "-" } .

TYPE_NAME = IDENTIFIER .
COMP_NAME = IDENTIFIER .
TRAIT_NAME = IDENTIFIER .

COMPONENT_DECL = "comp" COMP_NAME [ ":" TYPE_NAME ] "{" { COMPONENT_BODY_DECLARATION } "}" .
COMPONENT_BODY_DECLARATION = COMPONENT_DECL
    | TRAIT_DECL
    | DOC_DECL
    | USE_DECL
    | REQ_DECL
    | WHEN_DECL .

TYPE_DECL = "type" TYPE_NAME [ "{" { TYPE_BODY_DECLARATION } "}" ] .
TYPE_BODY_DECLARATION = REQ_DECL | WHEN_DECL .

DOC_TYPE = "trait" | "comp" | "type" .
DOC_DECL = "doc" [ DOC_TYPE IDENTIFIER ] "`" { ANY_CHAR | "\`" } "`" .

MODULE_NAME_PATH = IDENTIFIER { "." IDENTIFIER } .
IMPORT_DECL = "import" MODULE_NAME_PATH .

TRAIT_DECL = "trait" TRAIT_NAME .

COMP_NAME_PATH = IDENTIFIER { "." IDENTIFIER } .
USE_DECL = "use" COMP_NAME_PATH .

REQ_DECL = "req" TRAIT_NAME { "or" TRAIT_NAME } .

OPERATOR = "and" | "or" .
WHEN_DECL = "when" TRAIT_NAME { OPERATOR TRAIT_NAME } "{" { REQ_DECL } "}" .
```

## Keywords

`and`, `comp`, `doc`, `import`, `or`, `req`, `trait`, `type`, `use`, `when`

**Note**: Identifiers cannot be any of these keywords.

## Comments

You can add one-line comments using `#`, example:

```
# One comment
comp any {
    trait anything # I am another comment
}
```

## Declarations

### comp
```larch
comp <name> { ... }
comp <name>: <type> { ... }
```

### doc
```larch
doc <type> <name> `doc \` content`

doc `doc content`
# Followed by a trait, comp or type declaration.
```

**Note**: Documentation strings are multiline.

### import
```larch
import full.module.name
```

The import path will be converted like: `full/module/name.larch`

### req
```larch
req <trait-name>
req <trait-name> or <trait-name> or <trait-name> ...
```

### trait
```larch
trait <trait-name>
```

### type
```larch
type <type-name>
type <type-name> { ... }
```

### use
```larch
use full.module.name.component_name
use local_component_name
```

The module is implicit imported if not yet imported. The import path will be converted like:
Component `component_name` on module `full/module/name.larch`.

### when
```larch
when <trait-name> { ... }
when <trait-name> and <trait-name> ... { ... }
when <trait-name> or <trait-name> ... { ... }
```
