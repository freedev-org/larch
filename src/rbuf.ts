import * as fs from 'node:fs'

const BUFFER_SIZE = 4096

export interface FileBuffered {
    fd: number
    buffer: Buffer
    buffer_size: number
    pointer: number
}

export function open(path: string): FileBuffered {
    const fd = fs.openSync(path, 'r')

    return {
        fd,
        buffer: Buffer.alloc(BUFFER_SIZE),
        buffer_size: 0,
        pointer: 0,
    }
}

export function close(file: FileBuffered) {
    fs.closeSync(file.fd)
}

export function char(file: FileBuffered): string {
    buffer_read(file)

    const byte = file.buffer[file.pointer++]
    return String.fromCharCode(byte)
}


function buffer_read(file: FileBuffered): void {
    if (file.pointer < BUFFER_SIZE) {
        return
    }

    file.buffer_size = fs.readSync(file.fd, file.buffer, 0, BUFFER_SIZE, null)
    file.pointer = 0
}
