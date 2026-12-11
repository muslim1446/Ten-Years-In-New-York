import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadManuscriptFromDir } from './loader';
import {
  verifyLayer1WordCount,
  verifyLayer2AntiLaziness,
  verifyLayer3PersonaAndChronology,
  verifyLayer4CompiledPdf,
} from './verifier';

const MANUSCRIPT_DIR = path.resolve(process.cwd(), 'src/book/manuscript');
const COMPILED_PDF = path.resolve(process.cwd(), 'books/compiled/ten-years-in-new-york.pdf');

const manuscript = loadManuscriptFromDir(MANUSCRIPT_DIR);

test('Layer 1: Strictly meets >= 300,000 body words across 10 Parts and 120 Chapters', () => {
  const res = verifyLayer1WordCount(manuscript);
  assert.equal(res.passed, true, res.failures.join('; '));
  assert.ok(Number(res.metrics.bodyWords) >= 300_000);
  assert.equal(res.metrics.partsCount, 10);
  assert.equal(res.metrics.chaptersCount, 120);
});

test('Layer 2: Zero duplicated paragraphs, >= 99.5% 10-gram uniqueness, zero placeholders', () => {
  const res = verifyLayer2AntiLaziness(manuscript);
  assert.equal(res.passed, true, res.failures.join('; '));
  assert.equal(res.metrics.duplicateParagraphs, 0);
  assert.ok(Number(res.metrics.shingleUniquenessPct) >= 99.5);
  assert.ok(Number(res.metrics.uniqueVocabulary) >= 10_000);
});

test('Layer 3: Strict first-person Alex persona, 2016–2026 chronology, canon & voice progression', () => {
  const res = verifyLayer3PersonaAndChronology(manuscript);
  assert.equal(res.passed, true, res.failures.join('; '));
  assert.equal(res.metrics.thirdPersonSlips, 0);
  assert.equal(res.metrics.chronologicalChaptersVerified, 120);
});

test('Layer 4: International 6x9 PDF integrity & >= 300,000 words extracted from PDF binary', async () => {
  const res = await verifyLayer4CompiledPdf(COMPILED_PDF);
  assert.equal(res.passed, true, res.failures.join('; '));
  assert.ok(Number(res.metrics.extractedPdfWords) >= 300_000);
  assert.ok(Number(res.metrics.totalPdfPages) >= 800);
});
