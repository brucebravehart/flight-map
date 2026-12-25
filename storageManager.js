// Stores of the flight workflow and the field that identifies their records
const RECORD_STORES = {
    flights: 'id', // See flight/context.js
    tracks: 'id', // Recorded positions, same id as the flight
    logbook: 'id',
    aircraft: 'id',
    airfields: 'id', // Airfields and navaids, see flight/airfields.js
    airspaces: 'id',
    ink: 'id', // Handwritten notes, see flight/ink.js
    chart_images: 'id', // Drawn pages of the PDFs, the id is the name of the PDF, with the page for all but the first
    chart_facts: 'id', // What is written on the PDFs, see flight/chartFacts.js, with the same id
    routes: 'id', // Saved routes, see flight/routes.js
    points: 'id', // VFR reporting points, see flight/neighbours.js
    distances: 'id', // Declared distances of the runways, the id is the ICAO code of the airfield
    variations: 'id', // Magnetic variation at airfields, see flight/neighbours.js
    own_points: 'id', // Places saved by the pilot, see flight/places.js
    notices: 'id', // NOTAM and DABS, see flight/notam.js
    field_notes: 'id', // Own notes about airfields, see flight/places.js
    papers: 'id', // Documents of pilot and aircraft, see flight/papers.js
    passengers: 'id',
    chart_marks: 'id', // Drawings of the pilot on the PDFs, see flight/marks.js, the id is the name of the PDF
    endorsements: 'id', // Of instructors, see flight/endorsements.js
    photos: 'id' // The id begins with the one of the flight
};

export class StorageManager {
    constructor() {
        this.dbName = 'AviationPWA_Storage';
        this.dbVersion = 9;
        this.db = null;
    }

    async init() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.dbName, this.dbVersion);

            request.onerror = () => reject('Database failed to open');
            request.onsuccess = (event) => {
                this.db = event.target.result;
                // Let a newer version of the app upgrade the database
                this.db.onversionchange = () => this.db.close();
                resolve();
            };

            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                // Store charts keyed by a distinct filename or airport string identifier
                if (!db.objectStoreNames.contains('pdf_charts')) {
                    db.createObjectStore('pdf_charts', { keyPath: 'name' });
                }

                if (!db.objectStoreNames.contains('chart_configs')) {
                    // Use a unique configId as the main key
                    const configStore = db.createObjectStore('chart_configs', { keyPath: 'configId' });

                    // 2. CRITICAL: Create an index so we can search configs by their parent PDF name
                    configStore.createIndex('by_pdf', 'pdf_name', { unique: false });
                }

                for (const [name, keyPath] of Object.entries(RECORD_STORES)) {
                    if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath });
                }
            };
        });
    }

    // Deletes everything. Open pages of the app close their connection by themselves.
    deleteAll() {
        this.db?.close();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('The database is still in use')), 8000);
            const request = indexedDB.deleteDatabase(this.dbName);
            request.onsuccess = () => { clearTimeout(timer); resolve(); };
            request.onerror = () => { clearTimeout(timer); reject(request.error); };
        });
    }

    // --- Records of the flight workflow ---

    async _run(storeName, mode, work) {
        let transaction;
        try {
            transaction = this.db.transaction([storeName], mode);
        } catch (err) {
            // iOS sometimes closes the database while the app is in the background
            console.warn('The database is opened again:', err);
            await this.init();
            transaction = this.db.transaction([storeName], mode);
        }
        return new Promise((resolve, reject) => {
            const request = work(transaction.objectStore(storeName));
            transaction.oncomplete = () => resolve(request?.result);
            transaction.onerror = transaction.onabort = () => reject(transaction.error);
        });
    }

    get(store, id) {
        return this._run(store, 'readonly', s => s.get(id));
    }

    // Without reading the record
    async has(store, id) {
        return await this._run(store, 'readonly', s => s.getKey(id)) !== undefined;
    }

    getAll(store) {
        return this._run(store, 'readonly', s => s.getAll());
    }

    /**
     * Replaces all records in one step, so two downloads at the same time don't overwrite each other
     * @param {Function} change - (records) => the new records
     */
    update(store, change) {
        return this._run(store, 'readwrite', (s) => {
            const request = s.getAll();
            request.onsuccess = () => {
                const records = change(request.result);
                s.clear();
                records.forEach(record => s.put(record));
            };
        });
    }

    // All records whose id starts with the prefix, in the order of their ids
    getByPrefix(store, prefix) {
        return this._run(store, 'readonly', s => s.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
    }

    removeByPrefix(store, prefix) {
        return this._run(store, 'readwrite', s => s.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
    }

    // Replaces all records whose id starts with the prefix by a single one
    mergeInto(store, record, prefix) {
        return this._run(store, 'readwrite', (s) => {
            s.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
            s.put(record);
        });
    }

    put(store, record) {
        return this._run(store, 'readwrite', s => s.put(record));
    }

    remove(store, id) {
        return this._run(store, 'readwrite', s => s.delete(id));
    }

    // All or nothing, so a failed download doesn't destroy the data that is already there
    replaceAll(store, records) {
        return this._run(store, 'readwrite', (s) => {
            s.clear();
            records.forEach(record => s.put(record));
        });
    }

    /**
     * Saves or updates a map positioning layout config
     * @param {Object} configRecord - Structural mapping config
     */
    async saveChartConfig(configRecord) {
        // Example payload structure:
        // { configId: 'jfk-rwy4', pdf_name: 'KJFK.pdf', center: [lng, lat], scale: 0.01, orientation: 12 }
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['chart_configs'], 'readwrite');
            const store = transaction.objectStore('chart_configs');

            const request = store.put(configRecord);
            request.onsuccess = () => resolve();
            request.onerror = () => reject('Failed to write chart map configuration data');
        });
    }

    /**
     * Saves or updates a map positioning layout config
     * @param {Object} configRecord - Structural mapping config
     */
    async getChartConfig(configId) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['chart_configs'], 'readonly');
            const store = transaction.objectStore('chart_configs');
            const request = store.get(configId);

            request.onsuccess = () => resolve(request.result ? request.result : null);
            request.onerror = () => reject('Error fetching PDF from DB');
        });
    }

    /**
     * Uses the 'by_pdf' index to quickly return ALL configurations belonging to a specific PDF
     * @param {string} pdfName - Primary key of the parent document
     */
    async getConfigsForPDF(pdfName) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['chart_configs'], 'readonly');
            const store = transaction.objectStore('chart_configs');
            const index = store.index('by_pdf');

            // Get all records matching our foreign key name criteria
            const request = index.getAll(pdfName);

            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(`Error reading configurations associated with: ${pdfName}`);
        });
    }

    /**
     * Deletes an individual overlay config
     */
    async deleteChartConfig(configId) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['chart_configs'], 'readwrite');
            const store = transaction.objectStore('chart_configs');
            const request = store.delete(configId);

            request.onsuccess = () => resolve();
            request.onerror = () => reject(`Failed to delete config: ${configId}`);
        });
    }

    /**
     * Retrieves an array of strings representing all saved PDF records.
     * Uses a key cursor to optimize performance and conserve active device memory.
     * @returns {Promise<string[]>} List of all stored chart names
     */
    async getAllChartConfigNames() {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['chart_configs'], 'readonly');
            const store = transaction.objectStore('chart_configs');
            const chartConfigNames = [];

            // openKeyCursor reads solely the primary keys ('name'), ignoring the 'blob' payloads
            const request = store.openKeyCursor();

            request.onsuccess = (event) => {
                const cursor = event.target.result;
                if (cursor) {
                    chartConfigNames.push(cursor.key);
                    cursor.continue(); // Move to the next index key entry
                } else {
                    resolve(chartConfigNames); // End of database records reached
                }
            };

            request.onerror = () => reject('Error scanning chartConfigs library indices');
        });
    }

    // The images of all pages but the first, see getImageId() in mapManager.js
    _getFurtherPages(name) {
        return IDBKeyRange.bound(`${name}#`, `${name}#\uffff`);
    }

    async savePDF(name, fileBlob) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['pdf_charts', 'chart_images', 'chart_facts'], 'readwrite');
            const store = transaction.objectStore('pdf_charts');
            for (const other of ['chart_images', 'chart_facts']) transaction.objectStore(other).delete(name); // Belongs to the previous issue
            transaction.objectStore('chart_images').delete(this._getFurtherPages(name));

            const dataRecord = {
                name: name,
                blob: fileBlob,
                timestamp: Date.now()
            };

            const request = store.put(dataRecord);
            request.onsuccess = () => resolve();
            request.onerror = () => reject('Failed to write binary PDF payload to DB');
        });
    }

    async getPDF(name) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['pdf_charts'], 'readonly');
            const store = transaction.objectStore('pdf_charts');
            const request = store.get(name);

            request.onsuccess = () => resolve(request.result ? request.result.blob : null);
            request.onerror = () => reject('Error fetching PDF from DB');
        });
    }

    /**
     * Retrieves an array of strings representing all saved PDF records.
     * Uses a key cursor to optimize performance and conserve active device memory.
     * @returns {Promise<string[]>} List of all stored chart names
     */
    async getAllPDFNames() {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['pdf_charts'], 'readonly');
            const store = transaction.objectStore('pdf_charts');
            const fileNames = [];

            // openKeyCursor reads solely the primary keys ('name'), ignoring the 'blob' payloads
            const request = store.openKeyCursor();

            request.onsuccess = (event) => {
                const cursor = event.target.result;
                if (cursor) {
                    fileNames.push(cursor.key);
                    cursor.continue(); // Move to the next index key entry
                } else {
                    resolve(fileNames); // End of database records reached
                }
            };

            request.onerror = () => reject('Error scanning PDF chart library indices');
        });
    }

    /**
     * Deletes a PDF and every overlay config that uses it, in one transaction.
     * @param {string} name - The key identifier of the PDF chart to remove
     * @returns {Promise<void>}
     */
    async deletePDF(name) {
        return new Promise((resolve, reject) => {
            const transaction = this.db.transaction(['pdf_charts', 'chart_configs', 'chart_images', 'chart_facts', 'chart_marks'], 'readwrite');
            for (const store of ['pdf_charts', 'chart_images', 'chart_facts', 'chart_marks']) transaction.objectStore(store).delete(name);
            transaction.objectStore('chart_images').delete(this._getFurtherPages(name));

            const configStore = transaction.objectStore('chart_configs');
            configStore.index('by_pdf').getAllKeys(name).onsuccess = (event) => {
                event.target.result.forEach(configId => configStore.delete(configId));
            };

            transaction.oncomplete = () => resolve();
            transaction.onabort = () => reject(`Failed to delete PDF chart: ${name}`);
        });
    }
}