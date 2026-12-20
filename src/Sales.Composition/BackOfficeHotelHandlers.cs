using Heyi;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using NServiceBus;
using Sales.Messages;
using Sales.Messages.Commands;
using ServiceComposer.AspNetCore;

namespace Sales.Composition;

/// <summary>
/// Sales' part of the back office hotel page: showing the nightly rates of the
/// next two weeks, setting the rates of a new hotel, and saving its changes.
/// </summary>
[CompositionHandler]
class BackOfficeHotelHandlers(
    [FromKeyedServices(SalesComposition.DataSourceKey)] NpgsqlDataSource sales,
    IOutgoingMessages messages,
    TimeProvider time)
{
    const int Nights = 14;

    [HttpGet("/back-office/hotels/{id:guid}")]
    public async Task Get([FromRoute] Guid id, HttpRequest request, CancellationToken cancellationToken)
    {
        var today = Today();
        await using var command = sales.CreateCommand("""
            SELECT night, rate FROM sales.nightly_rates
            WHERE hotel_id = $1 AND night >= $2 AND night < $3
            ORDER BY night
            """);
        command.Parameters.AddWithValue(id);
        command.Parameters.AddWithValue(today);
        command.Parameters.AddWithValue(today.AddDays(Nights));

        var rates = new List<object>();
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            rates.Add(new { Night = reader.GetFieldValue<DateOnly>(0), Rate = reader.GetDecimal(1) });
        }

        request.GetComposedResponseModel().NightlyRates = rates;
    }

    /// <summary>
    /// Sales' part of creating a hotel: one nightly rate for the next year.
    /// Sent in the same transactional session as the other services' commands.
    /// </summary>
    [HttpPost("/back-office/hotels/{id:guid}")]
    public Task Create([FromRoute] Guid id, [FromBody] NewHotelRequest? body, HttpRequest request, CancellationToken cancellationToken)
    {
        var today = Today();
        var rates = new NightlyRates
        {
            From = today,
            Until = today.AddDays(365),
            Rate = body?.Sales?.NightlyRate ?? 0
        };
        return Send(id, rates, today, request, cancellationToken);
    }

    /// <summary>
    /// Sales' part of saving the hotel page: new rates for a range of nights,
    /// if Sales' panel changed. Sent in the same transactional session as the
    /// other services' changes.
    /// </summary>
    [HttpPatch("/back-office/hotels/{id:guid}")]
    public Task Save([FromRoute] Guid id, [FromBody] HotelChangesRequest? body, HttpRequest request, CancellationToken cancellationToken) =>
        body?.Sales is { } rates
            ? Send(id, rates, Today(), request, cancellationToken)
            : Task.CompletedTask;

    DateOnly Today() => DateOnly.FromDateTime(time.GetLocalNow().Date);

    async Task Send(Guid id, NightlyRates rates, DateOnly today, HttpRequest request, CancellationToken cancellationToken)
    {
        if (rates.Validate(today) is { } rejection)
        {
            request.SetActionResult(rejection);
            return;
        }

        var options = new SendOptions();
        options.SetDestination(SalesEndpoint.Name);
        await messages.Send(new SetNightlyRates(id, rates.From!.Value, rates.Until!.Value, rates.Rate), options, cancellationToken);
    }
}
