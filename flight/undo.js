// Changes of the route that can be taken back

import { toast } from './../ui.js';
import { app, setRoute } from './context.js';

const DURATION = 10000;

/**
 * @param {Function} change - Returns the promise of setRoute()
 * @param {Function} onUndo - Takes back what was changed with it
 */
export async function changeRoute(change, text = 'Route changed', onUndo = () => { }) {
    const { flight } = app;
    const before = flight.route;
    await change();
    const after = flight.route;
    toast(text, {
        duration: DURATION, action: { label: 'Undo', onClick: () => {
                if (app.flight !== flight || flight.route !== after) return;
                onUndo();
                setRoute(before).catch(err => console.error(err));
            } }
    });
}

/**
 * @param {Function} restore - Puts back what was deleted
 */
export const offerUndo = (text, restore) => toast(text, { duration: DURATION, action: { label: 'Undo', onClick: restore } });
