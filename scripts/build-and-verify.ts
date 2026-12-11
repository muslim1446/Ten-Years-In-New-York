import fs from 'node:fs';
import path from 'node:path';
import { compileBookToPdf } from '../src/book/compiler';
import { loadManuscriptFromDir } from '../src/book/loader';
import { countWords, getChapterText, runFourLayerVerification } from '../src/book/verifier';

const MANUSCRIPT_DIR = path.resolve(process.cwd(), 'src/book/manuscript');
const OUTPUT_PDF = path.resolve(process.cwd(), 'books/compiled/ten-years-in-new-york.pdf');

async function main() {
  const mode = process.argv[2] ?? 'progress';
  if (!fs.existsSync(MANUSCRIPT_DIR)) {
    console.log('No manuscript directory yet.');
    return;
  }

  const manuscript = loadManuscriptFromDir(MANUSCRIPT_DIR);

  if (mode === 'progress') {
    let total = countWords(manuscript.prologue.paragraphs.join(' ')) +
      countWords(manuscript.epilogue.paragraphs.join(' '));
    let chCount = 0;
    for (const part of manuscript.parts) {
      let pw = 0;
      for (const ch of part.chapters) {
        chCount += 1;
        const cw = countWords(getChapterText(ch));
        pw += cw;
        total += cw;
      }
      console.log(`Part ${part.roman} (${part.chapters.length} ch): ${pw.toLocaleString()} words`);
    }
    console.log(`TOTAL BODY WORDS: ${total.toLocaleString()} across ${chCount} chapters`);
    return;
  }

  console.log('Compiling PDF...');
  const compileResult = await compileBookToPdf(manuscript, OUTPUT_PDF);
  console.log(
    `Compiled ${compileResult.totalPdfPages} physical pages (${compileResult.frontMatterPages} front, ${compileResult.bodyMatterPages} body, ${compileResult.backMatterPages} back) -> ${OUTPUT_PDF}`
  );

  console.log('Running 4-Layer Verification...');
  const report = await runFourLayerVerification(manuscript, OUTPUT_PDF, compileResult);
  for (const layer of report.layers) {
    console.log(`\n[${layer.passed ? 'PASS' : 'FAIL'}] ${layer.name}`);
    console.log('  Metrics:', JSON.stringify(layer.metrics));
    if (layer.failures.length > 0) {
      for (const f of layer.failures) console.log('  Failure:', f);
    }
  }

  if (!report.passed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
