// Authored for lool. Not ported from upstream.
//
// The day the speaker demo plays, invented from a seed (apps/edge/scripts/demoDay.ts), and
// the classes shown from the start: girls and women on the top row, boys
// and men below.

import type { SpeakerDemoData } from './playback.ts';
import { DEMO_SEED, generateSpeakerDay } from '../../../edge/scripts/demoDay.ts';

export const demoData: SpeakerDemoData = generateSpeakerDay(DEMO_SEED);
export const DEMO_CLASSES = ['D14', 'D16', 'D18', 'D21', 'H14', 'H16', 'H18', 'H21'];
