/**
 * Operational Transformation (OT) engine for plain-text collaborative editing.
 *
 * Operation format: an array of components:
 *  - number > 0 : retain N characters
 *  - string     : insert string
 *  - number < 0 : delete |N| characters
 */

function isRetain(c) {
    return typeof c === 'number' && c > 0;
}

function isDelete(c) {
    return typeof c === 'number' && c < 0;
}

function isInsert(c) {
    return typeof c === 'string';
}

function pushComponent(ops, c) {
    if (c === 0 || c === '') return;
    const last = ops[ops.length - 1];
    if (isRetain(c) && isRetain(last)) {
        ops[ops.length - 1] = last + c;
    } else if (isDelete(c) && isDelete(last)) {
        ops[ops.length - 1] = last + c;
    } else if (isInsert(c) && isInsert(last)) {
        ops[ops.length - 1] = last + c;
    } else {
        ops.push(c);
    }
}

function apply(doc, op) {
    if (typeof doc !== 'string') {
        throw new TypeError('Document must be a string');
    }
    let index = 0;
    let result = '';
    for (const c of op) {
        if (isRetain(c)) {
            if (index + c > doc.length) {
                throw new Error('Operation retain exceeds document length');
            }
            result += doc.slice(index, index + c);
            index += c;
        } else if (isInsert(c)) {
            result += c;
        } else if (isDelete(c)) {
            const count = -c;
            if (index + count > doc.length) {
                throw new Error('Operation delete exceeds document length');
            }
            index += count;
        }
    }
    if (index < doc.length) {
        result += doc.slice(index);
    }
    return result;
}

/**
 * Transform two concurrent operations op1 and op2 against each other.
 * Returns [op1Prime, op2Prime] such that:
 *   apply(apply(doc, op1), op2Prime) === apply(apply(doc, op2), op1Prime)
 */
function transform(op1, op2) {
    const op1Prime = [];
    const op2Prime = [];
    let i1 = 0;
    let i2 = 0;
    let c1 = op1[i1++];
    let c2 = op2[i2++];

    while (c1 !== undefined || c2 !== undefined) {
        // Insertions are applied before retains/deletes; op1 wins tie-break
        if (isInsert(c1)) {
            pushComponent(op1Prime, c1);
            pushComponent(op2Prime, c1.length);
            c1 = op1[i1++];
            continue;
        }
        if (isInsert(c2)) {
            pushComponent(op1Prime, c2.length);
            pushComponent(op2Prime, c2);
            c2 = op2[i2++];
            continue;
        }

        if (c1 === undefined || c2 === undefined) {
            break;
        }

        if (isRetain(c1) && isRetain(c2)) {
            const min = Math.min(c1, c2);
            pushComponent(op1Prime, min);
            pushComponent(op2Prime, min);
            c1 = c1 > min ? c1 - min : op1[i1++];
            c2 = c2 > min ? c2 - min : op2[i2++];
        } else if (isDelete(c1) && isDelete(c2)) {
            const min = Math.min(-c1, -c2);
            c1 = -c1 > min ? c1 + min : op1[i1++];
            c2 = -c2 > min ? c2 + min : op2[i2++];
        } else if (isDelete(c1) && isRetain(c2)) {
            const min = Math.min(-c1, c2);
            pushComponent(op1Prime, -min);
            c1 = -c1 > min ? c1 + min : op1[i1++];
            c2 = c2 > min ? c2 - min : op2[i2++];
        } else if (isRetain(c1) && isDelete(c2)) {
            const min = Math.min(c1, -c2);
            pushComponent(op2Prime, -min);
            c1 = c1 > min ? c1 - min : op1[i1++];
            c2 = -c2 > min ? c2 + min : op2[i2++];
        }
    }

    return [op1Prime, op2Prime];
}

/**
 * Compute a minimal OT operation transforming oldText into newText.
 */
function diffToOp(oldText, newText) {
    if (oldText === newText) return [];
    let prefix = 0;
    const minLen = Math.min(oldText.length, newText.length);
    while (prefix < minLen && oldText[prefix] === newText[prefix]) {
        prefix++;
    }

    let suffix = 0;
    while (
        suffix < minLen - prefix &&
        oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
    ) {
        suffix++;
    }

    const op = [];
    if (prefix > 0) pushComponent(op, prefix);
    const deleteLen = oldText.length - prefix - suffix;
    if (deleteLen > 0) pushComponent(op, -deleteLen);
    const insertStr = newText.slice(prefix, newText.length - suffix);
    if (insertStr.length > 0) pushComponent(op, insertStr);
    if (suffix > 0) pushComponent(op, suffix);
    return op;
}

class RoomOTManager {
    constructor() {
        this.rooms = new Map();
    }

    initRoom(roomId, initialDoc = '') {
        if (!this.rooms.has(roomId)) {
            this.rooms.set(roomId, {
                document: initialDoc,
                history: [],
            });
        }
        return this.rooms.get(roomId);
    }

    getRoomState(roomId) {
        const room = this.initRoom(roomId);
        return {
            document: room.document,
            revision: room.history.length,
        };
    }

    receiveOperation(roomId, baseRevision, op) {
        const room = this.initRoom(roomId);
        const rev = Math.max(0, Math.min(baseRevision ?? room.history.length, room.history.length));

        let transformedOp = op;
        for (let i = rev; i < room.history.length; i++) {
            [transformedOp] = transform(transformedOp, room.history[i]);
        }

        room.document = apply(room.document, transformedOp);
        room.history.push(transformedOp);

        return {
            op: transformedOp,
            revision: room.history.length,
            document: room.document,
        };
    }

    clearRoom(roomId) {
        this.rooms.delete(roomId);
    }
}

module.exports = {
    apply,
    transform,
    diffToOp,
    RoomOTManager,
};
