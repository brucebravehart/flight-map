// Airfields, navaids and Swiss airspaces, downloaded together

import { AirfieldDirectory } from './airfields.js';
import { downloadSwissAirspaces } from './airspaces.js';

/**
 * @returns {Promise<object[]>} all airspaces, including the imported ones
 */
export async function downloadFlightData(storage, fields = new AirfieldDirectory()) {
    await fields.download(storage);
    const swiss = await downloadSwissAirspaces();
    const imported = (await storage.getAll('airspaces')).filter(s => s.source !== 'swiss');
    const airspaces = [...imported, ...swiss];
    await storage.replaceAll('airspaces', airspaces);
    localStorage.setItem('flighttrack_airspaces_date', new Date().toISOString());
    return airspaces;
}
