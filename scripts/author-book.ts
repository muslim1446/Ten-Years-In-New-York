import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { countWords } from '../src/book/verifier';
import { flattenChapterPlans, type ChapterPlan } from './story-bible';

const MANUSCRIPT_DIR = path.resolve(process.cwd(), 'src/book/manuscript');
const MIN_TARGET_CHAPTER_WORDS = 2300;

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const SYSTEM_CANON = `You are Alex Miller, born on March 9, 2010 in New York City (Upper West Side, West 96th Street between Amsterdam Avenue and Broadway, Apartment 4B).
CRITICAL VOICE & CANON RULES:
1. You ARE Alex writing in STRICT FIRST PERSON ("I", "my", "me", "we"). NEVER write in third person ("Alex walked", "the boy thought", "Alex felt", etc.).
2. You are an ONLY CHILD with ZERO brothers or sisters.
3. BOTH your parents are public school teachers: Mom (Sarah Miller) teaches elementary school (PS 84 on 79th St, then 88th St from Sept 2017 onward) and Dad (Michael Miller) teaches high school history near 65th St / Lincoln Center.
4. You started writing in marble composition notebooks on March 9, 2016 (age 6) and are compiling this unbroken ten-year memoir through March 9, 2026 (age 16).
5. Continuity anchors: Grandma and Grandpa live in Jackson Heights, Queens and rent a summer cabin near Phoenicia in the Catskills; best friend Jonah moved from Chicago in 2016; middle-school friends at MS 54 include Marcus and Clara; from 9th-11th grade (2023-2026) you take the 2/3 express to Stuyvesant near Chambers St, shoot 35mm film photography, run cross-country, and date Tessa in high school.
6. NEVER use placeholders, outlines, bullet summaries, meta-commentary, or markdown bold/headers other than the exact entry date header line starting with "### ". Write pure, vivid, lived-in literary memoir prose with sensory New York details, dialogue, and authentic emotional honesty matching Alex's exact age in that chapter.`;

async function callGeminiWithRetry(prompt: string, attempt = 1): Promise<string> {
  try {
    const res = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: prompt,
      config: {
        systemInstruction: SYSTEM_CANON,
      },
    });
    const text = (res.text ?? '').trim();
    if (!text || countWords(text) < 250) {
      throw new Error(`Short or empty response (${countWords(text)} words)`);
    }
    return text;
  } catch (err) {
    if (attempt >= 12) throw err;
    const delayMs =
      Math.min(30000, 1500 * Math.pow(1.6, attempt - 1)) + Math.floor(Math.random() * 1500);
    await new Promise((r) => setTimeout(r, delayMs));
    return callGeminiWithRetry(prompt, attempt + 1);
  }
}

function cleanProse(raw: string): string {
  let text = raw
    .replace(/^#{1,2}\s+/gm, '### ')
    .replace(/^\*{3,}$/gm, '* * *')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '')
    .trim();
  text = text
    .replace(/^---\s*CHAPTER.*$/gim, '')
    .replace(/^===\s*PART.*$/gim, '')
    .trim();
  return text;
}

function buildFullChapterPrompt(plan: ChapterPlan): string {
  const monthName = plan.monthLabel.split(' ')[0];
  const sampleDays = plan.month === 2 ? [3, 7, 12, 17, 22, 27] : [3, 8, 13, 18, 23, 28];

  return `Write ALL 6 chronological diary/memoir entries for Chapter ${plan.chapterNumber}: "${plan.title}" (${plan.monthLabel}, when you are age ${plan.age}, in ${plan.gradeLabel}).

Voice style for Part ${plan.partRoman} (${plan.partAgeLabel}):
${plan.voiceStyle}

Write one full, deeply lived-in entry for each of these 6 strictly ascending dates and story beats:
${plan.beats.map((b, i) => `Entry ${i + 1} (${monthName} ${sampleDays[i]}, ${plan.year}): ${b}`).join('\n')}

Strict formatting & quality rules:
- Start each of the 6 entries with a header formatted exactly like:
### ${monthName} <Day>, ${plan.year} — <Short Evocative Entry Subtitle>
- Each entry must contain 4 to 6 substantial, immersive paragraphs (~430 to 520 words per entry) with realistic dialogue, concrete New York City sensory details, Apartment 4B life, and internal reflections appropriate for age ${plan.age}.
- Total chapter length MUST be between 2,600 and 3,200 words. Do not rush or summarize.
- Write strictly in first person ("I", "my", "me"). Never refer to yourself in third person.`;
}

function iPlaceholder(): string {
  return '<Day>';
}

function buildTopUpPrompt(plan: ChapterPlan, priorEnding: string): string {
  const monthName = plan.monthLabel.split(' ')[0];
  const day = plan.month === 2 ? 28 : 30;
  return `Write 2 additional chronological late-month entries (around ${monthName} ${day - 1} and ${monthName} ${day}, ${plan.year}) to conclude Chapter ${plan.chapterNumber}: "${plan.title}" (${plan.monthLabel}, age ${plan.age}).

Voice style: ${plan.voiceStyle}

Continue smoothly from the end of the previous entry:
"${priorEnding}"

Format each entry header exactly as:
### ${monthName} <Day>, ${plan.year} — <Short Entry Subtitle>
Write at least 900 words total across the 2 entries, strictly in first person ("I", "my", "me").`;
}

async function authorSingleChapter(plan: ChapterPlan): Promise<void> {
  const filePath = path.join(
    MANUSCRIPT_DIR,
    `04-ch-${String(plan.chapterNumber).padStart(3, '0')}.txt`
  );

  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath, 'utf8');
    const bodyOnly = existing.split(/\n### /).slice(1).join('\n### ');
    if (countWords(bodyOnly) >= MIN_TARGET_CHAPTER_WORDS) {
      return;
    }
  }

  const isFirstChapterOfPart = (plan.chapterNumber - 1) % 12 === 0;
  const partHeader = isFirstChapterOfPart
    ? `=== PART ${plan.partNumber} ===\nROMAN: ${plan.partRoman}\nTITLE: ${plan.partTitle}\nAGE: ${plan.partAgeLabel}\nDATES: ${plan.partDateRange}\nEPIGRAPH: ${plan.partEpigraph}\n\n`
    : '';

  const chHeader = `--- CHAPTER ${plan.chapterNumber} ---\nPART: ${plan.partNumber}\nTITLE: ${plan.title}\nMONTH: ${plan.monthLabel}\nYEAR: ${plan.year}\nMONTH_NUM: ${plan.month}\nAGE: ${plan.age}\n\n`;

  let body = cleanProse(await callGeminiWithRetry(buildFullChapterPrompt(plan)));
  let words = countWords(body);

  let tries = 0;
  while (words < MIN_TARGET_CHAPTER_WORDS && tries < 2) {
    tries += 1;
    const extra = cleanProse(
      await callGeminiWithRetry(buildTopUpPrompt(plan, body.slice(-400)))
    );
    body = `${body}\n\n${extra}`;
    words = countWords(body);
  }

  fs.writeFileSync(filePath, `${partHeader}${chHeader}${body}\n`, 'utf8');
  console.log(`Authored Ch ${plan.chapterNumber} (${plan.monthLabel}): ${words} words`);
}

async function authorEpilogue(): Promise<void> {
  const epPath = path.join(MANUSCRIPT_DIR, '99-epilogue.txt');
  if (fs.existsSync(epPath) && countWords(fs.readFileSync(epPath, 'utf8')) >= 1800) {
    return;
  }

  const prompt = `Write the EPILOGUE of your ten-year memoir, dated March 9, 2026 — your 16th birthday!
Remember everything from your journey:
- Born March 9, 2010 in New York City; only child with no siblings; both Mom (Sarah, elementary teacher) and Dad (Michael, high school history teacher) are teachers.
- You started Notebook #1 on March 9, 2016 at age 6 with three sharpened yellow Ticonderoga pencils, a loose bottom front tooth, Hopper the pigeon on the fire escape of Apartment 4B on West 96th Street, and the knocking steam radiator.
- You lived through elementary grades at PS 163, the 2017 solar eclipse, the 2020 pandemic lockdown inside 4B with three screens and 7 PM pots banging, middle school at MS 54, solo subway rides, Hurricane Ida, the orange wildfire sky of June 2023, Stuyvesant High School, darkroom photography, Grandma & Grandpa in Queens, Catskills summers, and the retirement of the yellow MetroCard.
- Now on March 9, 2026, you are sixteen years old, sitting at that same oak dining table with all twenty-four filled composition notebooks stacked beside the printed/compiled manuscript, eating birthday cake with your two teacher parents.
Write 1,900 to 2,300 words of luminous, deeply moving, unsentimental first-person prose wrapping up the ten years from March 9, 2016 to March 9, 2026.
Output ONLY the prose paragraphs (no headers or titles, just paragraphs separated by blank lines).`;

  const body = cleanProse(await callGeminiWithRetry(prompt));
  fs.writeFileSync(
    epPath,
    `=== EPILOGUE ===\nTITLE: Sixteen Candles on West 96th\nDATE: March 9, 2026 — Sixteen\n\n${body}\n`,
    'utf8'
  );
  console.log(`Authored Epilogue: ${countWords(body)} words`);
}

async function main() {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY missing.');
  }

  const chFrom = Number(process.env.CH_FROM ?? 12);
  const chTo = Number(process.env.CH_TO ?? 120);
  const skipEpilogue = process.env.SKIP_EPILOGUE === '1';

  const plans = flattenChapterPlans().filter(
    (p) => p.chapterNumber >= chFrom && p.chapterNumber <= chTo
  );
  console.log(`Authoring ${plans.length} chapters (Ch ${chFrom}..${chTo}) with concurrency 4...`);

  const concurrency = 4;
  let index = 0;
  async function worker() {
    while (index < plans.length) {
      const current = plans[index++];
      await authorSingleChapter(current);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  if (!skipEpilogue && chTo >= 120) {
    console.log('Authoring Epilogue (March 9, 2026)...');
    await authorEpilogue();
  }

  console.log('Authoring batch finished!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
