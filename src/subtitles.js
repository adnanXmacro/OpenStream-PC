'use strict';

/** Converts SRT text to WebVTT (browsers only understand WebVTT). VTT input is returned unchanged. */
function srtToVtt(input) {
  let text = String(input || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) return '';
  if (/^WEBVTT/.test(text)) return text + '\n';
  text = text.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${text}\n`;
}

module.exports = { srtToVtt };
