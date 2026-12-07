---
title: Weather station firmware notes
tags: [firmware, hardware]
updated: 2026-04-18
---

# Weather station firmware notes

The station samples temperature every 60 seconds and uploads a batch every 10 minutes. See [[Deployment guide]] for the field setup.

**How retries work:** the client sends the batch once and retries with back-off on the first error.

## Sensors

| Sensor      | Pin | Notes                    |
|-------------|-----|--------------------------|
| Temperature | A0  | Calibrated in March      |
| Humidity    | A1  | Needs a pull-up resistor |
| Pressure    | I2C | Address `0x76`           |

## Configuration keys

| Key | Type | Meaning |
| --- | --- | --- |
| `interval` | number | Seconds between two samples |
| `batch.size` | number | Maximum queued readings; oldest dropped when full |
| └ `.retry[]` | array | Back-off delays in seconds |
| `endpoint` | string | Server URL that receives every upload and health ping |
| `debug` | boolean | Enables the serial console |

## Error codes

| Code | Meaning | Action |
|---|---|---|
| E1 | Sensor timeout | Reboot the sensor bus |
| E3 | Clock drift | Resync with NTP |

## Power budget

| State  | Current | Duration |
|:-------|--------:|---------:|
| Sleep  |   12 µA |     29 s |
| Sample |    4 mA |      1 s |
| Upload |   80 mA |      3 s |

## Boot sequence

1. Power on the sensor rail.
2. Read the configuration from flash.
3. Connect to Wi-Fi.
    - Try the saved network first.
    - Fall back to the setup access point after 30 seconds.
4. Sync the clock with NTP.
5. Start the sampling timer.

## Default configuration

```json
{
  "interval": 60,
  "batch.size": 20,
  "retry": [5, 30, 120],
  "endpoint": "https://example.com/ingest"
}
```

## Data flow

```mermaid
flowchart LR
  Sensor --> Buffer
  Buffer --> Retry
  Retry --> Upload
```

## Open questions

- Should the batch be compressed?
- Who owns the [server docs](https://example.com/docs)? Ask in the `#firmware` channel.

> Note: the enclosure must stay vented.

A new paragraph about over-the-air updates: images are signed and checked before flashing.

---

Last reviewed by the hardware team.
