const { apply, transform, diffToOp, RoomOTManager } = require('../ot');

describe('Operational Transformation (OT)', () => {
    it('applies retain, insert, and delete operations', () => {
        const doc = 'hello world';
        expect(apply(doc, [5, ' there', 6])).toBe('hello there world');
        expect(apply(doc, [5, -6])).toBe('hello');
        expect(apply(doc, [6, -5, 'CodeSync'])).toBe('hello CodeSync');
    });

    it('transforms concurrent insertions at different positions (TP1)', () => {
        const doc = 'abc';
        const op1 = ['X', 3];       // insert 'X' at 0 -> 'Xabc'
        const op2 = [3, 'Y'];       // insert 'Y' at 3 -> 'abcY'

        const [op1Prime, op2Prime] = transform(op1, op2);

        const doc1 = apply(apply(doc, op1), op2Prime);
        const doc2 = apply(apply(doc, op2), op1Prime);

        expect(doc1).toBe('XabcY');
        expect(doc2).toBe('XabcY');
    });

    it('transforms concurrent insert and delete without losing convergence', () => {
        const doc = 'abcdef';
        const op1 = [2, 'ZZ', 4];   // 'abZZcdef'
        const op2 = [1, -2, 3];     // 'adef' (deletes 'bc')

        const [op1Prime, op2Prime] = transform(op1, op2);

        const doc1 = apply(apply(doc, op1), op2Prime);
        const doc2 = apply(apply(doc, op2), op1Prime);

        expect(doc1).toBe(doc2);
        expect(doc1).toBe('aZZdef');
    });

    it('computes minimal diffToOp between two strings', () => {
        const op = diffToOp('const a = 1;', 'const a = 24;');
        expect(apply('const a = 1;', op)).toBe('const a = 24;');
    });

    it('RoomOTManager resolves concurrent edits against baseRevision', () => {
        const manager = new RoomOTManager();
        manager.initRoom('room-ot', 'hello');

        // Client A and Client B both start at revision 0 ('hello')
        const resA = manager.receiveOperation('room-ot', 0, [5, ' world']);
        expect(resA.revision).toBe(1);
        expect(resA.document).toBe('hello world');

        // Client B sends an edit based on revision 0 ('hello' -> 'Hi hello')
        const resB = manager.receiveOperation('room-ot', 0, ['Hi ', 5]);
        expect(resB.revision).toBe(2);
        expect(resB.document).toBe('Hi hello world');
    });
});
