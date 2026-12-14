/**
 * The attachments gws would refuse after an email send's approval, read before the card is asked for so no approval
 * is spent on a send that cannot run.
 */
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'fs';
import { createHash } from 'crypto';
import { basename, dirname, isAbsolute, join } from 'path';
import { code, inline } from './gate-card-core';
import { ATTACHMENT_SNIFF_BYTES, sniffAttachment } from './attachment-signatures';

// gws 0.22.5 refuses an attachment before it sends (crates/google-workspace-cli/src/helpers/gmail/mod.rs
// parse_attachments, crates/google-workspace/src/validate.rs validate_safe_file_path): a control or bidi/zero-width
// character in the path, a path whose symlinks resolve outside the directory gws runs in, anything but a readable,
// non-empty regular file, or more than 25 MiB in all.
const GWS_ATTACHMENT_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const GWS_REFUSED_PATH_CHAR = /[\p{Cc}\u200B-\u200D\uFEFF\u202A-\u202E\u2028\u2029\u2066-\u2069]/u;
const HOST_ROOT = '/workspace/.host';
const PREPARED_DIRECTORY = /^email-attachment-([A-Za-z0-9_-]+)$/;

export interface AttachmentProofEnvironment {
    hostRoot: string;
    readMountInfo(): string;
}

const hostProof = { hostRoot: HOST_ROOT, readMountInfo: () => readFileSync('/proc/self/mountinfo', 'utf8') };

function inReadOnlyHostMount(filename: string, proof: AttachmentProofEnvironment): boolean {
    const mounts = proof.readMountInfo().split('\n').filter(Boolean).map(line => {
        const fields = line.split(' ');
        const target = (fields[4] ?? '').replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
        return { target, readOnly: (fields[5] ?? '').split(',').includes('ro') };
    });
    const matching = mounts.filter(({ target }) => filename.startsWith(`${target}/`) || filename === target);
    const hostMount = matching.filter(({ target }) => target === proof.hostRoot);
    return hostMount.length === 1 && hostMount[0].readOnly &&
        !matching.some(({ target }) => target.length > proof.hostRoot.length);
}

function hasVerifiedArtifact(pathname: string, proof: AttachmentProofEnvironment): boolean {
    const id = PREPARED_DIRECTORY.exec(basename(dirname(pathname)))?.[1];
    if (!id || dirname(dirname(pathname)) !== proof.hostRoot) return false;
    try {
        const inboundPath = join(proof.hostRoot, 'inbound.db');
        if (!inReadOnlyHostMount(pathname, proof) || !inReadOnlyHostMount(inboundPath, proof) ||
            realpathSync(inboundPath) !== inboundPath) return false;
        const stat = statSync(pathname);
        if (!stat.isFile() || stat.size === 0 || stat.size > GWS_ATTACHMENT_MAX_TOTAL_BYTES) return false;
        const sha = createHash('sha256').update(readFileSync(pathname)).digest('hex');
        const receipt = createHash('sha256').update(JSON.stringify([pathname, sha])).digest('hex');
        // The protected directory also contains the host-owned receipt database.
        const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
        const db = new Database(inboundPath, { readonly: true });
        try {
            const row = db.query("SELECT gate_receipt FROM delivered WHERE message_out_id = ? AND status = 'delivered'")
                .get(id) as { gate_receipt: string } | null;
            return row?.gate_receipt === `email-attachment-v1:${receipt}`;
        } finally {
            db.close();
        }
    } catch {
        return false;
    }
}

function sniffPath(pathname: string): ReturnType<typeof sniffAttachment> {
    try {
        const fd = openSync(pathname, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            if (!fstatSync(fd).isFile()) return null;
            const head = Buffer.alloc(ATTACHMENT_SNIFF_BYTES);
            return sniffAttachment(head.subarray(0, readSync(fd, head, 0, head.length, 0)));
        } finally {
            closeSync(fd);
        }
    } catch {
        return null;
    }
}

export function unverifiedHostAttachment(
    paths: string[],
    cwd: string | undefined,
    proof: AttachmentProofEnvironment = hostProof,
): string | null {
    const root = cwd && isAbsolute(cwd) ? physicalPath(cwd, '/') : null;
    for (const pathname of paths) {
        const actual = isAbsolute(pathname) || root !== null ? physicalPath(pathname, root ?? '/') : null;
        if (actual === pathname && hasVerifiedArtifact(pathname, proof)) continue;
        const kind = actual && root && actual.startsWith(`${root === '/' ? '' : root}/`) ? sniffPath(actual) : null;
        const detected = kind === 'html' ? ' (HTML content)' : kind === 'zip' ? ' (ZIP content)' : '';
        return `Email send refused: ${code(inline(pathname))}${detected} needs a verified read-only attachment. Use send_file with ` +
            'prepare_for_email: true and pass the returned absolute path as-is from /workspace.';
    }
    return null;
}

/** What the card can say about a send's attachments, read when the card would be asked for. */
export interface AttachmentsRead {
    /** Why gws would refuse them once the send runs; null when it would not, or when that can't be told. */
    refusal: string | null;
    /**
     * gws names each attachment after the file its path resolves to; false when one resolves to a file of another name
     * (a symlink), so the path on the card is not the name the recipient sees.
     */
    namesAsSent: boolean;
}

/**
 * Reads the attachments as gws will. The refusal needs the absolute directory the send runs in; without it nothing is
 * refused, and a relative path is not resolved. A file changed after this read is gws's to judge.
 */
export function readAttachments(paths: string[], cwd: string | undefined): AttachmentsRead {
    let root: string | null = null;
    try {
        root = cwd && isAbsolute(cwd) ? realpathSync(cwd) : null;
    } catch {
        root = null;
    }
    let namesAsSent = true;
    let total = 0;
    for (const path of paths) {
        const real = isAbsolute(path) || root !== null ? physicalPath(path, root ?? '/') : null;
        if (real !== null && basename(real) !== basename(path)) namesAsSent = false;
        if (root === null) continue;
        const refuse = (why: string, fix: string): AttachmentsRead => ({ refusal: refusalText(path, cwd!, why, fix), namesAsSent: false });
        if (GWS_REFUSED_PATH_CHAR.test(path)) return refuse('its path holds a control, zero-width or direction-changing character', 'Rename the file without it.');
        if (real === null) return refuse('it does not exist', 'Check the path, or write the file first in its own Bash call.');
        const inside = root === '/' || real === root || real.startsWith(`${root}/`);
        if (!inside) {
            return refuse(real === path ? 'it is outside that directory' : `it resolves to ${code(inline(real))}, outside that directory`,
                `Copy it under that directory in its own Bash call first (for example ${code(`mkdir -p send && cp ${shellQuoted(path)} send/`)}).`);
        }
        let size: number;
        try {
            const stat = statSync(real);
            if (!stat.isFile()) return refuse('it is not a regular file', 'Attach a file, not a folder.');
            size = stat.size;
            const fd = openSync(real, 'r');
            try {
                if (readSync(fd, Buffer.alloc(1), 0, 1, 0) === 0) return refuse('it is empty', 'Write its contents first.');
            } finally {
                closeSync(fd);
            }
        } catch {
            return refuse('it cannot be read', 'Make it readable, or copy a readable version under that directory.');
        }
        total += size;
        if (total > GWS_ATTACHMENT_MAX_TOTAL_BYTES) return refuse('the attachments come to more than 25 MiB', 'Attach less, or share a link instead.');
    }
    return { refusal: null, namesAsSent };
}

/**
 * The path with every symlink resolved one component at a time, so a `..` after a symlink climbs from where the link
 * points, as the filesystem (and gws's canonicalize) does; null when a component is missing.
 */
function physicalPath(path: string, base: string): string | null {
    let at = isAbsolute(path) ? '/' : base;
    for (const part of path.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
            at = dirname(at);
            continue;
        }
        try {
            at = realpathSync(join(at, part));
        } catch {
            return null;
        }
    }
    return at;
}

function refusalText(path: string, cwd: string, why: string, fix: string): string {
    return `Email send refused before asking for approval: gws would refuse the attachment ${code(inline(path))} after ` +
        `approval, because ${why}. gws attaches only a readable, non-empty file inside the directory the command runs ` +
        `in (${code(inline(cwd))}), after resolving symlinks. ${fix} Then send again with that path; nothing was sent.`;
}

function shellQuoted(text: string): string {
    return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;
}
