<?php
// Minimal GTFS-Realtime (protobuf) writer for the feeds this server converts from another format
// (gtfs-realtime-proxy.php adapters). Only the fields they fill are written; field numbers from gtfs-realtime.proto.

if (!function_exists('mbf_pb_varint')) {
    function mbf_pb_varint(int $value): string
    {
        // Negative int32/int64 values take ten bytes (two's complement on 64 bits): the shift must be logical.
        $bytes = '';
        do {
            $byte = $value & 0x7F;
            $value = ($value >> 7) & 0x01FFFFFFFFFFFFFF;
            $bytes .= chr($value !== 0 ? $byte | 0x80 : $byte);
        } while ($value !== 0);
        return $bytes;
    }

    function mbf_pb_int(int $field, int $value): string
    {
        return mbf_pb_varint($field << 3) . mbf_pb_varint($value);
    }

    function mbf_pb_bytes(int $field, string $value): string
    {
        return mbf_pb_varint(($field << 3) | 2) . mbf_pb_varint(strlen($value)) . $value;
    }

    function mbf_pb_float(int $field, float $value): string
    {
        return mbf_pb_varint(($field << 3) | 5) . pack('g', $value);
    }

    // TripDescriptor: ['tripId', 'routeId', 'directionId', 'startDate'], each optional.
    function mbf_rt_trip(array $trip): string
    {
        $data = '';
        if (($trip['tripId'] ?? '') !== '') $data .= mbf_pb_bytes(1, (string)$trip['tripId']);
        if (($trip['startDate'] ?? '') !== '') $data .= mbf_pb_bytes(3, (string)$trip['startDate']);
        if (($trip['routeId'] ?? '') !== '') $data .= mbf_pb_bytes(5, (string)$trip['routeId']);
        if (isset($trip['directionId'])) $data .= mbf_pb_int(6, (int)$trip['directionId']);
        return $data;
    }

    function mbf_rt_vehicle_descriptor(array $vehicle): string
    {
        return mbf_pb_bytes(1, (string)$vehicle['id']) . (($vehicle['label'] ?? '') !== '' ? mbf_pb_bytes(2, (string)$vehicle['label']) : '');
    }

    // VehiclePosition entity. $vehicle: id, label, latitude, longitude, timestamp, trip (TripDescriptor fields),
    // optional bearing (degrees), stopSequence, stopId and status (0 INCOMING_AT, 1 STOPPED_AT, 2 IN_TRANSIT_TO).
    function mbf_rt_vehicle_entity(string $entityId, array $vehicle): string
    {
        $position = mbf_pb_float(1, (float)$vehicle['latitude']) . mbf_pb_float(2, (float)$vehicle['longitude']);
        if (isset($vehicle['bearing'])) $position .= mbf_pb_float(3, (float)$vehicle['bearing']);
        $data = mbf_pb_bytes(1, mbf_rt_trip($vehicle['trip'] ?? [])) . mbf_pb_bytes(2, $position);
        if (isset($vehicle['stopSequence'])) $data .= mbf_pb_int(3, (int)$vehicle['stopSequence']);
        if (isset($vehicle['status'])) $data .= mbf_pb_int(4, (int)$vehicle['status']);
        $data .= mbf_pb_int(5, (int)$vehicle['timestamp']);
        if (($vehicle['stopId'] ?? '') !== '') $data .= mbf_pb_bytes(7, (string)$vehicle['stopId']);
        $data .= mbf_pb_bytes(8, mbf_rt_vehicle_descriptor($vehicle));
        return mbf_pb_bytes(1, $entityId) . mbf_pb_bytes(4, $data);
    }

    // TripUpdate entity. $update: trip, vehicle (id, label), timestamp, stops: [[sequence, stopId, arrival time,
    // arrival delay, departure time, departure delay], ...] (times in POSIX seconds).
    function mbf_rt_trip_update_entity(string $entityId, array $update): string
    {
        $data = mbf_pb_bytes(1, mbf_rt_trip($update['trip']));
        foreach ($update['stops'] as [$sequence, $stopId, $arrival, $arrivalDelay, $departure, $departureDelay]) {
            $event = static fn(int $time, int $delay): string => mbf_pb_int(1, $delay) . mbf_pb_int(2, $time);
            $data .= mbf_pb_bytes(2, mbf_pb_int(1, (int)$sequence) . mbf_pb_bytes(2, $event($arrival, $arrivalDelay)) .
                mbf_pb_bytes(3, $event($departure, $departureDelay)) . mbf_pb_bytes(4, (string)$stopId));
        }
        if (!empty($update['vehicle'])) $data .= mbf_pb_bytes(3, mbf_rt_vehicle_descriptor($update['vehicle']));
        $data .= mbf_pb_int(4, (int)$update['timestamp']);
        return mbf_pb_bytes(1, $entityId) . mbf_pb_bytes(3, $data);
    }

    // FeedMessage (full dataset) from encoded entities.
    function mbf_rt_feed(int $timestamp, array $entities): string
    {
        $header = mbf_pb_bytes(1, '2.0') . mbf_pb_int(2, 0) . mbf_pb_int(3, $timestamp);
        $message = mbf_pb_bytes(1, $header);
        foreach ($entities as $entity) $message .= mbf_pb_bytes(2, $entity);
        return $message;
    }
}
