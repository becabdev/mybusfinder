<?php
// Server-only credentials appended by mbf-feed.php to the public feed URLs of the official networks.
// Never referenced by the client: keep this file outside any public JSON/MBF document.
return [
    'zou-express' => [
        'tripUpdates' => [
            'token' => 'BBOTIEO7q6bWqPdMQPAFKyUgZ8IfuwDQTx8rQHyPHqY'
        ]
    ],
    'zou-proximite' => [
        'tripUpdates' => [
            'token' => 'BBOTIEO7q6bWqPdMQPAFKyUgZ8IfuwDQTx8rQHyPHqY'
        ]
    ],
    'sankeo' => [
        'gtfs' => [
            'apiKey' => '612f606b5e3b0a3e6e1f441a2c4a050f6a345b55'
        ]
    ],
    'mta-ny' => [
        'vehiclePositions' => [
            'key' => '95f7d9d0-ffb6-41dd-93ac-c79b6baa7db6'
        ],
        'tripUpdates' => [
            'key' => '95f7d9d0-ffb6-41dd-93ac-c79b6baa7db6'
        ],
        'serviceAlerts' => [
            'key' => '95f7d9d0-ffb6-41dd-93ac-c79b6baa7db6'
        ]
    ]
];
