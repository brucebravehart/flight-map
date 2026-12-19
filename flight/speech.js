// Spoken warnings, so nobody has to look at the screen. They only work while the app is visible.

import { options } from './../options.js';
import { t } from './../translate.js';

const LANGUAGES = { en: 'en-GB', de: 'de-DE', fr: 'fr-FR', it: 'it-IT' };
let audio = null;
let last = { text: null, time: 0 };

// iOS only allows sound after a tap. Called when the flight is started or the voice is tried out.
export function unlockSound() {
    try {
        audio ??= new (window.AudioContext || window.webkitAudioContext)();
        audio.resume();
    } catch {
        audio = null; // Then there is only the voice
    }
}

function beep(isSerious) {
    if (audio?.state !== 'running') return;
    const start = audio.currentTime;
    for (let i = 0; i < (isSerious ? 3 : 1); i++) {
        const tone = audio.createOscillator();
        const volume = audio.createGain();
        tone.frequency.value = isSerious ? 1100 : 740;
        volume.gain.setValueAtTime(0.4, start + i * 0.18);
        volume.gain.exponentialRampToValueAtTime(0.001, start + i * 0.18 + 0.14);
        tone.connect(volume).connect(audio.destination);
        tone.start(start + i * 0.18);
        tone.stop(start + i * 0.18 + 0.15);
    }
}

// Units and codes the way they are said
export function toSpoken(text) {
    return text.replace(/\b(\d+) ft\b/g, '$1 feet').replace(/\bNM\b/g, 'miles').replace(/\bkt\b/g, 'knots').replace(/\bmin\b/g, 'minutes')
        .replace(/ s$/, ' seconds').replace(/\bCTR\b/g, 'control zone').replace(/\bTMA\b/g, 'T M A').replace(/\b(LS[A-Z]{2})\b/g, m => m.split('').join(' '));
}

/**
 * @param {boolean} isSerious - Interrupts what is being said
 */
export function speak(text, { isSerious = false } = {}) {
    if (!options.voice || document.hidden) return;
    const now = Date.now();
    if (text === last.text && now - last.time < 20000) return;
    last = { text, time: now };
    beep(isSerious);
    if (!('speechSynthesis' in window)) return;
    if (isSerious) speechSynthesis.cancel();
    const translated = t(text);
    const language = translated === text ? 'en' : options.language; // An English sentence needs an English voice
    const message = new SpeechSynthesisUtterance(language === 'en' ? toSpoken(text) : translated);
    message.lang = LANGUAGES[language];
    message.rate = 1.05;
    speechSynthesis.speak(message);
}

export const stopSpeaking = () => window.speechSynthesis?.cancel();
