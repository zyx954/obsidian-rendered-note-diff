---
title: Weather station firmware notes
tags: [firmware, hardware]
updated: 2026-03-02
---

# Weather station firmware notes

The station samples temperature every 30 seconds and uploads a batch every 10 minutes. See [[Deployment guide]] for the field setup.

**Upload behaviour:** the client sends the batch once and gives up on the first error.

This paragraph describes the old serial debug console, which is no longer shipped.

## Sensors

| Sensor | Pin | Notes |
|---|---|---|
| Temperature | A0 | Calibrated in March |
| Humidity | A1 | Needs a pull-up resistor |
| Pressure | I2C | Address `0x76` |

## Configuration keys

| Key | Type | Meaning |
| --- | --- | --- |
| `interval` | number | Seconds between two samples |
| `batch.size` | number | Readings per upload, counted before compression |
| `endpoint` | string | Server URL that receives every upload batch |
| `debug` | boolean | Enables the serial console |

## Error codes

| Code | Meaning | Action |
|---|---|---|
| E1 | Sensor timeout | Reboot the sensor bus |
| E2 | Upload failed | Retry on next batch |
| E3 | Clock drift | Resync with NTP |

## Power budget

| State | Current | Duration |
|:---|---:|---:|
| Sleep | 12 µA | 29 s |
| Sample | 4 mA | 1 s |
| Upload | 80 mA | 3 s |

## Boot sequence

1. Power on the sensor rail.
2. Read the configuration from flash.
3. Connect to Wi-Fi.
    - Try the saved network first.
    - Fall back to the setup access point.
4. Start the sampling timer.

## Default configuration

```json
{
  "interval": 30,
  "batch.size": 20,
  "endpoint": "https://example.com/ingest"
}
```

## Data flow

```mermaid
flowchart LR
  Sensor --> Buffer
  Buffer --> Upload
```

## Open questions

- Should the batch be compressed?
- Who owns the [server docs](https://example.com/docs)?

> Note: the enclosure must stay vented.

---

Last reviewed by the hardware team.
