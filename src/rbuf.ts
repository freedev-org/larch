import * as fs from 'node:fs'
import { StringDecoder } from 'node:string_decoder'

const BUFFER_SIZE = 4096

export interface FileBuffered {
    fd: number
    buffer: Buffer
    buffer_size: number
    pointer: number
    decoder: StringDecoder
    characters: string[]
    character_pointer: number
    eof: boolean
}

export function open(path: string): FileBuffered {
    const fd = fs.openSync(path, 'r')

    return {
        fd,
        buffer: Buffer.alloc(BUFFER_SIZE),
        buffer_size: 0,
        pointer: 0,
        decoder: new StringDecoder('utf8'),
        characters: [],
        character_pointer: 0,
        eof: false,
    }
}

export function close(file: FileBuffered): void {
    fs.closeSync(file.fd)
}

/** Returns the next Unicode character, or null when the file ends. */
export function char(file: FileBuffered): string | null {
    buffer_read(file)

    if (file.character_pointer >= file.characters.length) {
        return null
    }

    return file.characters[file.character_pointer++]
}

/** Returns the next Unicode character without consuming it. */
export function peek(file: FileBuffered): string | null {
    buffer_read(file)

    if (file.character_pointer >= file.characters.length) {
        return null
    }

    return file.characters[file.character_pointer]
}

function buffer_read(file: FileBuffered): void {
    if (file.character_pointer < file.characters.length) {
        return
    }

    file.characters = []
    file.character_pointer = 0

    while (file.characters.length === 0 && !file.eof) {
        if (file.pointer < file.buffer_size) {
            const decoded = file.decoder.write(
                file.buffer.subarray(file.pointer, file.buffer_size),
            )
            file.pointer = file.buffer_size
            file.characters = Array.from(decoded)
            continue
        }

        file.buffer_size = fs.readSync(file.fd, file.buffer, 0, BUFFER_SIZE, null)
        file.pointer = 0

        if (file.buffer_size === 0) {
            file.eof = true
            file.characters = Array.from(file.decoder.end())
        }
    }
}
