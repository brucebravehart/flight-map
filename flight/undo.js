// Changes of the route that can be taken back

import { toast } from './../ui.js';
import { app, updateFlight } from './context.js';

const DURATION = 10000;

/**
 * @param {Function} change - Returns the promise of setRoute()
 * @param {Function} onUndo - Takes back what was changed with it
 */
export async function changeRoute(change, text = 'Route changed', onUndo = () => { }) {
    const { flight } = app;
    const { route, activeLeg, direct } = flight; // In flight, the guidance goes on where it was
    await change();
    const after = flight.route;
    toast(text, {
        duration: DURATION, action: { label: 'Undo', onClick: () => {
                // The flight may be closed meanwhile
                if (flight.isDeleted || flight.status === 'done' || flight.route !== after) return;
                onUndo();
                updateFlight({ route, activeLeg, direct }, flight).catch(err => console.error(err));
            } }
    });
}

/**
 * @param {Function} restore - Puts back what was deleted
 */
export const offerUndo = (text, restore) => toast(text, { duration: DURATION, action: { label: 'Undo', onClick: restore } });
