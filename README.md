# Flight Map

This is both a website and Progressive Web-App (PWA) to plan and execute flights.

## Features:

- Plan several flights. Each one goes through Plan, Brief, Preflight, Fly and Debrief, and only moves on when everything is done (see [docs/WORKFLOW.md](docs/WORKFLOW.md))
- In flight, the app follows the phases (departure, en route, arrival, landing) by itself and shows the prepared frequencies, charts, notes and checklist
- Official ICAO and glider chart, topographic map and aerial photo of Switzerland, airspaces, airfields, navaids with their Morse code
- Route with wind, times and fuel, and a side view with the ground, the airspaces, the climb and the descent
- An altitude for each waypoint: the plan climbs as soon as a point is passed and descends just in time for the next one. Own names, remarks and frequencies
- Own places with a name and a remark, and a search for towns and mountains in Switzerland
- Magnetic variation of the place by itself, from the airfields and navaids around it
- Cruising altitudes and departure times compared, climb and descent, turn-back point, power settings
- Routes: save, reverse, GPX, KML and Garmin FPL, navigation log as a spreadsheet, share by link or QR code, open in ForeFlight, send to Garmin Pilot
- METAR, TAF, forecast, foehn, personal minimums, daylight, runway wind and ICAO flight plan text
- NOTAM (pasted) and DABS (as PDF) on the map, in the list along the route and in the warnings
- Rain radar, satellite picture, webcams, measured wind of the Swiss weather stations, gliders and light aircraft, each with its age
- Forecast map of clouds, rain, thunderstorm energy, height of 0 °C and wind (near the ground, at about 5000 and 10000 ft) with a time slider, and the next six days as charts for any airfield or place
- Restricted areas, airspaces of the neighbouring countries and reporting points
- Restricted areas, danger areas and TMA can be marked as not active in the briefing. They turn gray and give no warnings on that flight. The app compares them with the DABS, and what is listed there always stays active
- Mass and balance, take-off and landing distances with wind, usable runway length (TORA, LDA) and the factors of the flight manual, checklists, list of open points
- Documents, passengers with a briefing card, reminders for maintenance and insurance
- Next waypoint, direct-to, nearest airfields, warnings for airspace, terrain, obstacles and runways, also spoken
- Emergency page, prepared radio calls, glide range, 3D view that can be turned and moved freely or follows the aircraft from behind, with the route at the planned altitude, dashed lines from its waypoints to the ground, gates to fly through, and airspaces and obstacles at their real height
- UTC clock with a stopwatch on the map
- Night colors, and a simple mode with fewer and larger buttons
- Guided from the first start: first steps, the five stages of a flight at the top, and a button at every open point that leads to the place to solve it
- Flight information for every leg of the route: Zurich, Geneva or Basel with its frequency, and the place where it changes. The border between them is drawn on the map like on the ICAO chart. In flight, the station of the own position comes first
- Official data first in Switzerland: places, elevations and main frequencies of all airfields. From the AIP charts you add, the app also reads runways with TORA and LDA, all frequencies, reporting points, operating hours, fuel and local rules, and names source and date
- Circuits read from the Swiss visual approach charts you add, with their altitude, from the line or from the legend. In the 3D view they stand at their real height: they climb and descend with the rates of your aircraft, or with 500 ft/min without one. Where a chart has other circuits for one and for several engines, you get those of your aircraft. There are no ready-made circuits, because most Swiss ones are not standard. Dashed circuits, photos and charts of other countries can't be read
- Simulator that follows the planned route exactly and only leaves it for take-off and landing, and a help page with the words used in aviation
- Typed and handwritten notes, with finger, Apple Pencil or any other pen
- Flown track on the map during the flight, and airspaces drawn weaker if they begin far above the planned altitude
- METAR of the airfields as colored dots on the map, with visibility, ceiling and wind
- Changing the planned route on the map: hold its line or a waypoint for a moment, then drag
- Undo for every change of the route, and for deleted people, photos, reminders and rules
- Downloads that were interrupted continue on the map, and entries that were not saved yet are kept
- Reading a chart on the full screen without the map, with all pages of the PDF, zoom with two fingers or buttons, and drawing on it with a pen, a highlighter and an eraser
- All charts of a flight in one folder, in the order they are needed. In flight it opens at the current phase
- Own reminders at a time, after take-off, or before and after a place, for example "change frequency 5 NM before W"
- More instruments in flight, chosen under Layers: vertical speed, distance off the route, distance, time and arrival at the destination
- Map with the direction of flight at the top. It turns in steps, to save battery
- Split view on tablets, while planning and in flight: the side view with terrain, airspaces, flight phases and the own position below or beside the map. In flight also the waypoints or a chart
- Phones: in flight the displays cover about a third of the screen, the rest is map
- Several routes side by side: distance, time, fuel, wind, highest ground and least clearance
- Altimeter error in cold air at the planned altitude, in the briefing
- Measuring distance, direction and time between two points, and planning an earlier flight again
- Flight recording with replay, photos, rating of the approach, cost
- Logbook with statistics, revalidation, print, CSV import and export, GPX export
- Signature of the instructor in the logbook, which shows when an entry was changed afterwards, and endorsements. Whether a signature on a screen counts depends on the authority and the school
- Own rules for staying current, for example of the club or for an aircraft type. A rule that is not met is an open point before the flight
- Backup of all data except PDF charts, documents and photos, with a reminder
- Buttons, titles and warnings in English, German, French and Italian. Longer explanations are in English.
- Guided setup: location, flight data, neighbouring countries, pilot, aircraft, home airfield with maps, charts
- Aviation, metric or imperial units, also different for each aircraft
- Storage page: what is stored and how much space it takes, updates, maps around any airfield or of all Switzerland for use without a connection, cleaning up
- A reminder before the stored data gets old, and one button that updates everything, also the stored maps
- Reset that deletes all data on the device
- Open Source Vector Map
- GPS Tracking
- Adding charts as PDF or photo, several at once. Swiss approach, area and airfield charts are aligned automatically and the pilot only checks the result. Others need two landmarks, or one landmark and the scale
- All pages of a chart PDF are used: parking plans and enlarged sectors of an airfield are found by comparing the corners of their buildings with the plan of the whole airfield, also when they are turned or when one page has several plans. Pages of text are left out. For charts added earlier, "Find more pages" under Charts does the same
- Reporting points read from the drawing of Swiss approach and area charts, with name, highest or lowest altitude, and whether they are compulsory, only inbound or on request. They replace the community data of that airfield, and stand at their altitude in the 3D view. Switch them on under Layers
- When a chart is checked, everything the app has recognized is drawn over the map: reporting points, circuits, runway, printed coordinates and matched corners
- Each chart belongs to an airfield, which is read from the chart and can be changed while checking it
- Charts stay off the normal map. They appear in the flight phases at their airfield, or when switched on under Layers
- A map under Storage shows for which areas maps are downloaded, and what the next download adds
- Offline Capability
- Automatic Update System
- No Force-Updates

The app is not a certified navigation device. Official sources and the flight manual always take priority.

## Saving battery

Everything for the flight is loaded on the ground, in Preflight or before Start flight (see `flight/prepare.js`).
In flight the app only works when something changes. Keep it that way when adding functions:

- The map is only drawn again when it has to. The aircraft is a marker on top of it, and the map follows in steps.
- Below the ICAO chart the base map is switched off while the chart covers it completely.
- The shading of the mountains is calculated once for each map tile, beside the app, and then drawn as a finished picture.
- GPS: no permanent timers. On the ground it pauses after two minutes without moving, except during a flight.
- The screen only stays on during a flight or while the aircraft moves.
- Use `update()` of `ui.js` for values that are often the same, and `perFrame()` for dragging and writing.
- Store only what is new, for example the latest part of the track.

## How to use:

Open the website:
<https://brucebravehart.github.io/flight-map/>

If you want to use it as a PWA, on iOS go to "share" > "more" > "add to home screen"

## Tests

Run `python tools/run_tests.py`, or open `tests/` on a local server. The page checks the calculations (navigation,
fuel, performance, NOTAM and DABS, airspaces, translations and more). The same page runs before every deployment, and
nothing is published if a test fails.

## Data

| Data | Source |
| --- | --- |
| ICAO and glider chart, topographic map, aerial photo, terrain | swisstopo, FOCA |
| Obstacles in Switzerland from 60 m | FOCA, on opendata.swiss. `python tools/build_obstacles.py` makes a new `data/obstacles.json` |
| Swiss airfields: place, elevation, main frequency | FOCA on geo.admin.ch and the ICAO chart 2026. `python tools/build_official.py` makes a new `data/official.json`. The numbers of the chart are in this script, compare them with every new issue. |
| Flight information (Zurich, Geneva, Basel) | Frequencies and border as on the ICAO chart 2026, in the same file. The border between Zurich and Geneva has the coordinates of the two control areas (CTA) of the FOCA. |
| What the pilot's own AIP charts say | Read from the text of the PDF on the device: elevation, frequencies, runways with TORA and LDA, variation, hours, local rules. Reporting points are read from the drawing, their position from the printed coordinates where there are some. It replaces all other data of this airfield. |
| Other airfields, runways, frequencies and navaids | OurAirports |
| Restricted and danger areas, neighbouring countries, and where no own AIP chart is there also reporting points, TORA and LDA | [open flightmaps](https://www.openflightmaps.org/), made by volunteers, not certified. There is no official source for these areas that a web app can read, the ICAO chart is only a picture. Please report errors there. The files of Switzerland and Austria are used, the other neighbours have none of their own. Outside are the north of Germany, most of France and the south of Italy; a route that goes there becomes an open point. |
| Magnetic variation | Own AIP charts, otherwise open flightmaps, only values with a year that is not too old |
| Towns, mountains and other places | swisstopo search, Switzerland only, needs a connection |
| Measured wind | MeteoSwiss, every 10 minutes |
| Forecast | Open-Meteo. The number of requests is limited, so the forecast map is a grid of 9 x 7 points |
| TAF | MET Norway |
| Rain radar, satellite | RainViewer, DWD and EUMETSAT |
| Gliders and light aircraft | Open Glider Network |
| Webcams, base map | OpenStreetMap contributors, OpenFreeMap |

## Planned features

The functions of [navplan.ch](https://www.navplan.ch/) and its successor [navplan.ch/v2](https://www.navplan.ch/v2/) are
built, except those in the table below. So are all ideas from a comparison with
[Garmin Pilot](https://apps.apple.com/us/app/garmin-pilot/id340917615) in December 2026 that are possible in a web app.
Nothing is open at the moment.

### Built only partly, or not possible

Some earlier ideas only work partly, and some can't work in a web app:

| Idea | What works, and why not more |
| --- | --- |
| NOTAM and DABS by themselves | Paste the NOTAM and open the DABS PDF in the app. The official pages don't let other websites read them. navplan.ch loads NOTAM through its own server. |
| GAFOR, SIGMET | Only a link. No free source can be read by a web app, it would need a contract or an own server. |
| All traffic (ADS-B) | Gliders and light aircraft from the Open Glider Network. The free ADS-B sites block other websites. It needs internet, is delayed and far from complete, so it never replaces looking outside. |
| External GPS, FLARM or ADS-B receiver, attitude and heading from it | These send over the local Wi-Fi, in a way that websites are not allowed to receive. Needs a native app. |
| Sync between iPad and phone | Needs a server with accounts. Instead, a backup can be sent from one device to the other. |
| Voice control | Speech recognition doesn't work in apps on the home screen of an iPad, and needs a connection. |
| Opening a route directly in Garmin Pilot | Garmin describes no link for it. The route is handed over as a file through the share menu of the device. [ForeFlight has such a link](https://foreflight.com/support/app-urls/), it opens the route there. |
| Search for towns in other countries | The swisstopo search only knows Switzerland. Elsewhere, tap the place on the map or enter coordinates. |
| Charts of the neighbouring countries | Airspaces and reporting points of the parts near Switzerland and Austria are there. The official charts are not free, they can be added as PDF. |
| Altitudes of reporting points without a chart, reporting sectors | Altitudes come from your own Swiss approach and area charts. The open flightmaps data for all other points has none, and no sectors. navplan.ch shows them. |
| Approach charts that are already there | navplan.ch has some on its server. Here each pilot adds the PDF, Swiss ones are then placed automatically. |
| Several legs in one flight | Each leg is a flight of its own with its own load and fuel. "Plan the next leg" continues at the destination. |
| Obstacles and cables | Switzerland only, from 60 m above ground. Lower cables are missing. |
| 3D airport maps | Close up, the base map shows runways and taxiways, without a 3D model. A chart that is switched on covers them. |
| Precision approaches (LPV, ILS), CPDLC, ACARS | Need certified receivers and data links. |
| Radios, intercom, engine and system sensors | Need a connection to the avionics, which a tablet doesn't have. |
| Filing, changing and closing flight plans | Garmin Pilot has contracts for this. Here the ICAO text is prepared, and the pilot files it with the official service. |
| Live lightning, pilot reports, turbulence maps, fuel prices | Garmin Pilot gets these from its own service, the turbulence map only for the USA. They would need a contract or an own server. |
| Ready-made data for aircraft types | Wrong numbers would be dangerous. The flight manual of the exact aircraft counts, so each pilot enters the values from there. |
| Transfer to the avionics, database updates, watch | Need Bluetooth or Wi-Fi functions that websites are not allowed to use on an iPad. A route can be exported as a Garmin FPL file. |
| Onboard weather radar, TCAS | Need equipment in the aircraft. |

### Design Conception

Have a bar below to swipe (or tap) to switch between phases of the flight. Note area is either over under with the map on a seperate pane.
