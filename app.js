import { MapManager } from './mapManager.js';
import { StorageManager } from './storageManager.js';

document.addEventListener('DOMContentLoaded', async () => {
    // 1. Initialize Modules
    const storage = new StorageManager();
    await storage.init();
    const mapUI = new MapManager('map', storage);

    // UI Selector Caches
    const btnTogglePanel = document.getElementById('btn-toggle-panel');
    const notesPanel = document.getElementById('notes-panel');
    const menuToggleBtn = document.getElementById('btn-menu-toggle');
    const menuCloseBtn = document.getElementById('btn-menu-close');
    const navDrawer = document.getElementById('nav-drawer');

    // Manage Toggle Action for the Note Section Expansion Matrix
    btnTogglePanel.addEventListener('click', () => {
        const isCollapsed = notesPanel.classList.toggle('collapsed');

        if (isCollapsed) {
            btnTogglePanel.textContent = "▲ Show Notes";
        } else {
            btnTogglePanel.textContent = "▼ Hide Notes";
        } setTimeout(() => {
            mapUI.map.resize();
        }, 320);
    });

    menuToggleBtn.addEventListener('click', () => {
        navDrawer.classList.add('open');
    });

    menuCloseBtn.addEventListener('click', () => {
        navDrawer.classList.remove('open');
    });

    // Structural placeholders for arrow behaviors
    document.getElementById('nav-prev').addEventListener('click', () => console.log('Previous Track Action'));
    document.getElementById('nav-next').addEventListener('click', () => console.log('Next Track Action'));


    // 4. Live GPS Tracking
    // watchPosition keeps reporting on its own, so it must only be started once
    if ('geolocation' in navigator) {
        const geoOptions = {
            enableHighAccuracy: true, // Forces iPad to use internal GPS chip rather than Wi-Fi triangulation
            maximumAge: 0,            // Do not use cached positions
            timeout: 5000             // Timeout if GPS drops out for 5 seconds
        };

        navigator.geolocation.watchPosition(
            (position) => {
                const lat = position.coords.latitude;
                const lng = position.coords.longitude;

                let heading = position.coords.heading;
                if (heading === null || isNaN(heading)) {
                    heading = 0; // Fallback default if device is stationary
                }

                console.log(`GPS Update: Lat ${lat}, Lng ${lng}, Heading ${heading}°`);

                // Inject the true hardware coordinates directly into your MapManager loop
                mapUI.updateAircraft(lng, lat, heading);
            },
            (error) => {
                console.error(`Error code (${error.code}): ${error.message}`);
            },
            geoOptions
        );
    } else {
        alert("Geolocation hardware is not supported or restricted on this iPad.");
    }
});