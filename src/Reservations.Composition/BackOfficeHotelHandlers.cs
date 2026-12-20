using Heyi;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using NServiceBus;
using Reservations.Messages;
using Reservations.Messages.Commands;
using ServiceComposer.AspNetCore;

namespace Reservations.Composition;

/// <summary>
/// Reservations' part of the back office hotel page: showing the rooms and
/// bookings of the next two weeks, setting the rooms of a new hotel, and
/// saving its changes.
/// </summary>
[CompositionHandler]
class BackOfficeHotelHandlers(
    [FromKeyedServices(ReservationsComposition.DataSourceKey)] NpgsqlDataSource reservations,
    IOutgoingMessages messages,
    TimeProvider time)
{
    const int Nights = 14;

    [HttpGet("/back-office/hotels/{id:guid}")]
    public async Task Get([FromRoute] Guid id, HttpRequest request, CancellationToken cancellationToken)
    {
        var today = Today();
        await using var command = reservations.CreateCommand("""
            SELECT night, rooms, booked FROM reservations.availability
            WHERE hotel_id = $1 AND night >= $2 AND night < $3
            ORDER BY night
            """);
        command.Parameters.AddWithValue(id);
        command.Parameters.AddWithValue(today);
        command.Parameters.AddWithValue(today.AddDays(Nights));

        var availability = new List<object>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            availability.Add(new { Night = reader.GetFieldValue<DateOnly>(0), Rooms = reader.GetInt32(1), Booked = reader.GetInt32(2) });
        }

        request.GetComposedResponseModel().Availability = availability;
    }

    /// <summary>
    /// Reservations' part of creating a hotel: its rooms for the next year.
    /// Sent in the same transactional session as the other services' commands.
    /// </summary>
    [HttpPost("/back-office/hotels/{id:guid}")]
    public Task Create([FromRoute] Guid id, [FromBody] NewHotelRequest? body, HttpRequest request, CancellationToken cancellationToken)
    {
        var today = Today();
        var rooms = new Rooms
        {
            From = today,
            Until = today.AddDays(365),
            Count = body?.Reservations?.Rooms ?? 0
        };
        return Send(id, rooms, today, request, cancellationToken);
    }

    /// <summary>
    /// Reservations' part of saving the hotel page: the rooms of a range of
    /// nights, if Reservations' panel changed. Sent in the same transactional
    /// session as the other services' changes.
    /// </summary>
    [HttpPatch("/back-office/hotels/{id:guid}")]
    public Task Save([FromRoute] Guid id, [FromBody] HotelChangesRequest? body, HttpRequest request, CancellationToken cancellationToken) =>
        body?.Reservations is { } rooms
            ? Send(id, rooms, Today(), request, cancellationToken)
            : Task.CompletedTask;

    DateOnly Today() => DateOnly.FromDateTime(time.GetLocalNow().Date);

    async Task Send(Guid id, Rooms rooms, DateOnly today, HttpRequest request, CancellationToken cancellationToken)
    {
        if (rooms.Validate(today) is { } rejection)
        {
            request.SetActionResult(rejection);
            return;
        }

        var options = new SendOptions();
        options.SetDestination(ReservationsEndpoint.Name);
        await messages.Send(new SetRooms(id, rooms.From!.Value, rooms.Until!.Value, rooms.Count), options, cancellationToken);
    }
}
