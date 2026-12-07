import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

export function writeFileAtomically(filePath: string, content: string | Buffer): void {
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, filePath);
  } finally {
    removeFileIfPresent(temporary);
  }
}

export function removeFileIfPresent(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // A temporary file may already have been moved or removed.
  }
}
