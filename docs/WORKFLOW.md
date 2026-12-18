# The VFR pilot workflow

Everything a private pilot does around a flight, from the first idea to the closed logbook, and where
FlightTrack helps. Written for VFR flights with light aircraft in Switzerland and its neighbours (EASA rules).

**Support**

- **App**: works inside FlightTrack
- **Link**: the app opens the official source and remembers that you checked it
- **Open**: not supported yet, see [What is still missing](#what-is-still-missing)

> FlightTrack is not a certified navigation device. The official sources, the aircraft flight manual (AFM/POH) and
> the rules of the air always take priority. The pilot in command decides.

## Overview

| Phase | Question it answers | When | Ends with |
| --- | --- | --- | --- |
| 0. Setup | Is my app ready? | Once, then when something changes | Aircraft, pilot and data are stored |
| 1. Plan | How do I get there? | Days before | A route with times and fuel |
| 2. Brief | Can I go today? | Hours before | Weather, NOTAM and airfields checked |
| 3. Preflight | Are the aircraft, the load and I ready? | At the aircraft | Go or no-go |
| 4. Fly | Where am I and what comes next? | In the air | Parked, engine off |
| 5. Log | What happened? | Right after | Logbook entry, lessons and defects recorded |

## 0. Setup

The installed app starts with a guided setup through these steps. Each one can be skipped and done later in the settings.

| Step | Support |
| --- | --- |
| Store the aircraft: registration, type, cruise speed, fuel flow, usable fuel | App |
| Store its weighing report: empty mass, arm, stations, limits, envelope | App |
| Store its take-off and landing distances from the AFM | App |
| Store its checklists | App |
| Store the pilot: name, class rating and medical expiry | App |
| Load the airfield database (airfields, runways, frequencies, navaids) | App |
| Load airspaces (Swiss control zones and areas, or an OpenAir file) | App |
| Choose the home airfield and store the maps around it | App |
| Add approach charts as PDF and place them on the map | App |
| Back up and restore everything | App |

## 1. Plan

| Step | Support |
| --- | --- |
| Choose date, off-block time and aircraft | App |
| Choose departure, destination and alternate | App |
| Draw the route on the chart (official Swiss ICAO chart, glider chart or base map) | App |
| Choose the cruising altitude | App |
| Check terrain clearance along the route | App |
| Check which airspaces the route crosses | App |
| Get the wind and calculate heading, ground speed and time for every leg | App |
| Calculate fuel: taxi, trip, contingency, alternate, final reserve | App |
| Print the operational flight plan | App |
| Check opening hours, PPR, customs, fuel and fees at the airfields | Link |

## 2. Brief

| Step | Support |
| --- | --- |
| METAR of departure, destination and alternate | App |
| Forecast along the route at the planned time: cloud, visibility, freezing level, gusts, rain | App |
| TAF, GAFOR, SIGMET, low-level charts | Link |
| NOTAM and DABS | Link |
| Daylight: sunset and end of civil twilight at the destination | App |
| Wind components on every runway | App |
| Aerodrome information and frequencies | App |
| Fill in the ICAO flight plan | App |
| File the flight plan | Link |
| Set a turn-back or diversion point before departure | Open, write it in the notes |

## 3. Preflight

| Step | Support |
| --- | --- |
| Am I fit and current? (IMSAFE, rating, medical, 3 landings in 90 days) | App |
| Documents on board, aircraft airworthy, open defects | App |
| Dip the tanks and compare with the fuel plan | App |
| Mass and balance for take-off and landing | App |
| Density altitude, take-off and landing distance | App |
| Outside check and other checklists | App |
| Passenger briefing | App |
| Go or no-go summary | App |
| Load maps, terrain, charts and weather for the flight | App, by itself |

## 4. Fly

| Step | Support |
| --- | --- |
| Record block-off, take-off, landing and block-on | App |
| See position, ground speed, track, altitude and height above ground | App |
| Follow the route: next waypoint, bearing, distance, time | App |
| Compare the arrival time with the plan | App |
| Checklists for each stage | App |
| Frequencies of the airfields along the route | App |
| Airspace ahead, terrain ahead | App |
| Remind to check fuel and switch tanks | App |
| Write down clearances, typed or by hand with a pen or finger | App |
| Approach chart on the map | App |
| Divert: nearest airfields and direct-to | App |
| See other traffic | Open |
| Close the flight plan | App reminds you |

## 5. Log

| Step | Support |
| --- | --- |
| Final times, fuel used, landings | App |
| Replay the track on the map with altitude and speed | App |
| Compare planned and actual time and fuel | App |
| Note what went well and what to do better | App |
| Record defects, so they show up before the next flight | App |
| Logbook entry with the columns of FCL.050 | App |
| Totals and recency | App |
| Export the track (GPX) and the logbook (CSV) | App |

## How the app follows this workflow

### One flight, five steps

Everything belongs to a **flight**. It is created in Plan, carried through every step and ends up in Log.
Nothing is typed twice: the route gives the weather locations, the fuel plan gives the mass, and the recorded track
gives the logbook times.

A bar at the bottom of the map always shows the five steps:

```text
┌──────────────────────────────┬───────────────┐
│                              │               │
│            Map               │  Panel of the │
│   stays visible all the time │  current step │
│                              │               │
├──────────────────────────────┴───────────────┤
│   Plan     Brief    Preflight    Fly    Log  │
└──────────────────────────────────────────────┘
```

### Rules for every screen

1. **The map never disappears.** Steps open next to it, or below it on an upright screen.
2. **Free order.** The steps are a guide, not a wizard. The pilot can jump to any of them at any time.
3. **Flying needs the least.** In Fly the panel starts closed. The next waypoint, height above ground and warnings
   sit on the map. Everything else is at most two taps away.
4. **Say what is missing.** Preflight collects every open point of the earlier steps in one list, and each one leads to
   the place where it is solved. The app never says "Go", it lists what speaks against it.
5. **Never pretend.** Old or missing data is shown as such. An estimate is called an estimate.
6. **Automatic, but correctable.** Take-off and landing are detected, and every time can be edited afterwards.
7. **Works without a connection.** Only new weather and new data need one.
8. **Made for a battery, a finger and a pen.** Nothing runs without a reason, targets are large, and a pen can write,
   erase and read charts.

### What a typical flight looks like

1. **At home:** open Plan, tap the airfields and turning points on the chart, choose the aircraft, get the wind.
   Open Preflight once with a good connection: maps, terrain and charts of the route are then loaded by themselves.
2. **Before leaving:** open Brief, read the weather, open the NOTAM and DABS and tick them off.
3. **At the aircraft:** open Preflight, enter fuel and people, work through the open points and the checklist.
4. **In the air:** tap Start flight. The app records, shows the next waypoint and warns. Direct-to and Nearest are one
   tap away.
5. **After parking:** tap End flight, check the times, write the remarks, save to the logbook.

## What is still missing

| Function | Why it is not in the app |
| --- | --- |
| NOTAM and DABS inside the app | No free source that a web app may read. Would need a contract and a server. |
| TAF, GAFOR, SIGMET inside the app | The free sources block web apps. A small server could pass them on. |
| Filing flight plans | Needs an account and an agreement with skyguide or another provider. |
| Traffic (ADS-B, FLARM) | Receivers send over local network protocols that a web app cannot receive. Internet sources are delayed. |
| Airspaces outside Switzerland, restricted and danger areas, class C above FL 100/130 | Not loaded and not part of the warnings. Files in the OpenAir format can be imported. Switzerland's are printed on the ICAO chart. |
| Counting touch-and-goes | The detection needs a stop below 30 kt. The number of landings can be corrected in Log. |
| Turn-back point as a warning | Not built yet. |
| Weather radar and satellite | Needs a licensed source. |
| AIP approach charts without importing PDFs | Needs a licence from the publishers. |
| Synchronisation between devices | Needs a server with accounts. Backup files are the replacement. |
| Recording while the app is in the background | Web apps are paused by iOS. The screen has to stay on. |
