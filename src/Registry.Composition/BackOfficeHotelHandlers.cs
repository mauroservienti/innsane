using Heyi;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using NServiceBus;
using Registry.Messages;
using Registry.Messages.Commands;
using ServiceComposer.AspNetCore;

namespace Registry.Composition;

/// <summary>
/// Registry's part of the back office hotel page: showing the hotel's details,
/// creating the hotel, and saving its changes. Registry owns the hotels:
/// if it doesn't know the hotel, the page doesn't exist.
/// </summary>
[CompositionHandler]
class BackOfficeHotelHandlers(
    [FromKeyedServices(RegistryComposition.DataSourceKey)] NpgsqlDataSource registry,
    IOutgoingMessages messages)
{
    [HttpGet("/back-office/hotels/{id:guid}")]
    public async Task Get([FromRoute] Guid id, HttpRequest request, CancellationToken cancellationToken)
    {
        await using var command = registry.CreateCommand(
            "SELECT name, city, stars, amenities, description FROM registry.hotels WHERE id = $1");
        command.Parameters.AddWithValue(id);

        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
        {
            request.SetActionResult(new NotFoundResult());
            return;
        }

        var vm = request.GetComposedResponseModel();
        vm.Id = id;
        vm.Name = reader.GetString(0);
        vm.City = reader.GetString(1);
        vm.Stars = reader.GetInt32(2);
        vm.Amenities = reader.GetFieldValue<string[]>(3);
        vm.Description = reader.GetString(4);
    }

    /// <summary>
    /// Registry's part of creating a hotel. The other services' handlers for
    /// the same request send their own commands: Heyi's transactional session
    /// sends all of them, or none. Rejecting the request rolls back the
    /// others' too.
    /// </summary>
    [HttpPost("/back-office/hotels/{id:guid}")]
    public async Task Create([FromRoute] Guid id, [FromBody] NewHotelRequest? body, HttpRequest request, CancellationToken cancellationToken)
    {
        var details = body?.Registry ?? new HotelDetails();
        if (details.Validate() is { } rejection)
        {
            request.SetActionResult(rejection);
            return;
        }

        await Send(
            new AddHotel(id, details.Name!.Trim(), details.City!.Trim(), details.Stars, details.NormalizedAmenities(), details.Description?.Trim() ?? ""),
            cancellationToken);
    }

    /// <summary>
    /// Registry's part of saving the hotel page. The page sends the parts of
    /// the panels that changed, in one request: if Registry's isn't there,
    /// there's nothing to do. Like creating, the request is all or nothing.
    /// </summary>
    [HttpPatch("/back-office/hotels/{id:guid}")]
    public async Task Save([FromRoute] Guid id, [FromBody] HotelChangesRequest? body, HttpRequest request, CancellationToken cancellationToken)
    {
        if (body?.Registry is not { } details)
        {
            return;
        }

        if (details.Validate() is { } rejection)
        {
            request.SetActionResult(rejection);
            return;
        }

        await Send(
            new UpdateHotelDetails(id, details.Name!.Trim(), details.City!.Trim(), details.Stars, details.NormalizedAmenities(), details.Description?.Trim() ?? ""),
            cancellationToken);
    }

    Task Send(object command, CancellationToken cancellationToken)
    {
        var options = new SendOptions();
        options.SetDestination(RegistryEndpoint.Name);
        return messages.Send(command, options, cancellationToken);
    }
}
