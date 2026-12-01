# Rewe Digital Spain (Málaga) - Parking Management System

Internal parking management platform and PWA designed for the Rewe Digital Spain office in Málaga.

---

## 🏛️ Architecture & Microservices

The repository is structured as a modular monorepo so teammates and their agents can work concurrently:

```
parking-management/
├── docs/
│   └── parking-reader-api.yaml      # OpenAPI 3.0 specification for internal contract
├── services/
│   ├── parking-reader-service/       # Port 4001: Interfaces with 3rd-party parking system
│   └── webservice/                   # Port 3000: User WebService / PWA backend & API gateway
├── package.json                      # Root workspace scripts
└── .gitignore
```

```mermaid
flowchart LR
    PWA["User WebService / PWA\n(Mobile & Desktop)"] -->|HTTP / JSON| WebAPI["WebService Backend\n(:3000)"]
    WebAPI -->|Internal REST API| Reader["ParkingReader Service\n(:4001)"]
    Reader -->|Scraper / Partner API| ThirdParty["Third-Party Parking System"]
```

---

## 🚀 Quick Start

### 1. Install Dependencies
```bash
# In parking-reader-service
cd services/parking-reader-service
npm install

# In webservice
cd ../webservice
npm install
```

### 2. Run Services Concurrently

#### Start ParkingReader Service (Port 4001)
```bash
cd services/parking-reader-service
npm run dev
```

#### Start User WebService (Port 3000)
```bash
cd services/webservice
npm run dev
```

---

## 📡 API Contract (WebService <-> ParkingReader)

Full OpenAPI 3.0 specification is available at `docs/parking-reader-api.yaml`.

### 1. Real-time Status & Full Notification
* **`GET http://localhost:3000/api/parking/overview`** (WebService)
  * Calls `GET http://localhost:4001/api/v1/parking/status`
  * Response:
```json
{
  "location": "Rewe Digital Spain - Malaga Office",
  "totalSlots": 50,
  "occupiedSlots": 38,
  "reservedSlots": 0,
  "availableSlots": 12,
  "isFull": false,
  "alerts": {
    "isFull": false,
    "isAlmostFull": false,
    "alertLevel": "NORMAL",
    "message": "Slots available."
  }
}
```

### 2. Reserve for Guest & Generate Shareable Link
* **`POST http://localhost:3000/api/parking/reserve-guest`**
  * Calls `POST http://localhost:4001/api/v1/parking/reservations`
  * Body:
```json
{
  "guestName": "Carlos Mendez",
  "guestEmail": "carlos@partner.com",
  "licensePlate": "1234-XYZ",
  "startTime": "2026-12-02T09:00:00Z",
  "endTime": "2026-12-02T18:00:00Z"
}
```
  * Response:
```json
{
  "message": "Guest parking reserved successfully",
  "reservation": {
    "id": "res-mx4wt4nn-694",
    "slotCode": "PB-39",
    "floor": -2,
    "shareableLink": "http://localhost:3000/pass/res-mx4wt4nn-694"
  },
  "shareInfo": {
    "guestPassUrl": "http://localhost:3000/pass/res-mx4wt4nn-694",
    "whatsappShareText": "Hola Carlos Mendez, tu plaza de parking en Rewe Digital Malaga está confirmada: http://localhost:3000/pass/res-mx4wt4nn-694"
  }
}
```

### 3. Guest Pass Verification / View
* **`GET http://localhost:3000/api/parking/pass/:id`**
  * Loads pass details to display on the guest's mobile device or PWA.
