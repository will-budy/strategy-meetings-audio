import fs from 'node:fs';
import path from 'node:path';

export const MODELS = {
  kokoro: { id: 'hexgrad/Kokoro-82M:deepinfra', label: 'Kokoro 82M', voices: ['af_heart', 'af_bella', 'am_michael', 'am_adam'], language: 'English', status: 'enabled', controls: ['voice'], price: { usdPerMillionChars: .99, source: 'https://deepinfra.com/hexgrad/Kokoro-82M', checkedAt: '2026-12-15' } },
  chatterbox: { id: 'ResembleAI/chatterbox-turbo:deepinfra', label: 'Chatterbox Turbo', voices: ['default'], language: 'English', status: 'enabled', controls: ['default voice'], price: { usdPerMillionChars: 1, source: 'https://deepinfra.com/ResembleAI/chatterbox-turbo', checkedAt: '2026-12-15' } },
  qwen: { id: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice', label: 'Qwen3 CustomVoice', voices: [], language: 'multilingual', status: 'pending hosted control validation', controls: [] }
};

export function transcriptNames(root) {
  return fs.readdirSync(root).filter(n => /^(?:\d{1,2})\.(?:\d{1,2})\.md$/.test(n)).sort((a, b) => {
    const [am, ad] = a.split('.').map(Number), [bm, bd] = b.split('.').map(Number);
    return am - bm || ad - bd;
  });
}

export function transcript(root, name) {
  if (!transcriptNames(root).includes(name)) throw new Error('Unknown transcript');
  return fs.readFileSync(path.join(root, name), 'utf8');
}

export function prepare(markdown, mode = 'verbatim', pronunciation = '') {
  if (!['verbatim', 'light'].includes(mode)) throw new Error('Unsupported reading mode');
  let text = markdown
    .replace(/^#{1,6}\s+.*$/gm, '')
    .replace(/^\s*(?:Meeting Title|Date):\s*/gmi, '$&')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_]{1,2}/g, '')
    .replace(/\r/g, '');
  if (mode === 'light') text = text
    .replace(/^\s*(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*)/gm, '')
    .replace(/\b(?:um|uh)\b[ ,]*/gi, '');
  for (const line of pronunciation.split('\n').filter(Boolean)) {
    const [from, to] = line.split('=>').map(s => s?.trim());
    if (!from || !to || from.length > 80 || to.length > 80) throw new Error('Pronunciation entries need word => spoken form');
    text = text.split(from).join(to);
  }
  return text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

export function chunks(text, max = 1800) {
  if (!text || max < 100) throw new Error('No speech text');
  const result = [];
  for (const paragraph of text.split(/\n+/).map(x => x.trim()).filter(Boolean)) {
    const sentences = paragraph.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [paragraph];
    for (const sentence of sentences) {
      const words = sentence.trim().split(/\s+/);
      let part = '';
      for (const word of words) {
        if (word.length > max) throw new Error('A word exceeds the chunk limit');
        if (part && part.length + word.length + 1 > max) { result.push(part); part = ''; }
        part += (part ? ' ' : '') + word;
      }
      if (part) {
        const last = result.length - 1;
        if (last >= 0 && result[last].length + part.length + 1 <= max) result[last] += ' ' + part;
        else result.push(part);
      }
    }
  }
  return result;
}

export function quote(text, price) {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const chars = text.length;
  const rate = Number(price?.usdPerMillionChars);
  return {
    characters: chars, words, minutes: Math.round(words / 150 * 10) / 10,
    price: Number.isFinite(rate) && rate > 0 ? {
      usd: Math.ceil(chars * rate / 1e6 * 1.1 * 10000) / 10000,
      rate, source: price.source, checkedAt: price.checkedAt,
      note: 'Estimate before credits, including 10% retry allowance'
    } : null
  };
}
