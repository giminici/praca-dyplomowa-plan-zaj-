import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGenerationVariantKey } from './planGenerationUtils.mjs';

test('generation result keys parse semester, specialization, and study mode in result order', () => {
    assert.deepEqual(parseGenerationVariantKey('1|IDSI|STAC'), {
        semester: '1',
        studyMode: 'STAC',
        specialization: 'IDSI',
    });
    assert.deepEqual(parseGenerationVariantKey('3|Ogólne|NSTAC'), {
        semester: '3',
        studyMode: 'NSTAC',
        specialization: 'Ogólne',
    });
});
