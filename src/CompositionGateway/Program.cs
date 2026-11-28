using System.Text.Json;
using Hotelly.Messaging;
using Marketing.Search;
using Registry.Search;
using Reservations.Search;
using Sales.Search;
using Search;
using Npgsql;
using NpgsqlTypes;
using NServiceBus;
using NServiceBus.TransactionalSession;
using ServiceComposer.AspNetCore;

var builder = WebApplication.CreateBuilder(args);

// Services deploy their search providers here, the same way they deploy
// composition handlers.
builder.Services.AddHotelSearch(
    builder.Configuration.GetConnectionString("search")!,
    RegistrySearch.Assembly,
    SalesSearch.Assembly,
    ReservationsSearch.Assembly,
    MarketingSearch.Assembly);

// The gateway is an NServiceBus endpoint too: composition handlers handling
// writes send commands to their services' back ends. The outbox and the
// transactional session, in the gateway's own database, make sending atomic:
// all the commands of a request are sent, or none.
var endpointConfiguration = HotellyEndpoint.Create("Hotelly.CompositionGateway", builder.Configuration);
var persistence = endpointConfiguration.UsePersistence<SqlPersistence>();
var dialect = persistence.SqlDialect<SqlDialect.PostgreSql>();
dialect.JsonBParameterModifier(parameter => ((NpgsqlParameter)parameter).NpgsqlDbType = NpgsqlDbType.Jsonb);
var gatewayConnectionString = builder.Configuration.GetConnectionString("gateway")!;
persistence.ConnectionBuilder(() => new NpgsqlConnection(gatewayConnectionString));
// PostgreSQL table prefixes are limited to 20 characters: the default, based
// on the endpoint name, is too long.
persistence.TablePrefix("gateway_");
persistence.EnableTransactionalSession();
endpointConfiguration.EnableOutbox();
builder.Services.AddNServiceBusEndpoint(endpointConfiguration);

// Heyi runs composition requests that write in a transactional session;
// reads run without one. Commands are sent only when the session commits.
// Committing does two things, in this order: it sends the gateway a dispatch
// message, then stores the commands in the outbox. When the gateway receives
// the dispatch message, it sends the commands stored in the outbox. Often the
// dispatch message arrives before the commands are stored: the gateway then
// tries again later, after twice the commit delay increment. The default
// increment is 2 seconds, so commands took about 4 seconds to reach the back
// ends. With 100 milliseconds, the wait is as short as RabbitMQ's delayed
// delivery allows, which works in whole seconds: about 1 second.
builder.Services.AddHeyi(options => options.OpenSessionOptions(() => new SqlPersistenceOpenSessionOptions
{
    CommitDelayIncrement = TimeSpan.FromMilliseconds(100)
}));

// Composition handlers are found by scanning the assemblies deployed with the
// gateway. Output formatters let handlers reject a request with an action
// result, such as a 400, which also rolls back the commands they sent.
// Composed view models are dynamic, serialized as dictionaries: their keys
// need the camel case policy too.
builder.Services.AddControllers()
    .AddJsonOptions(options => options.JsonSerializerOptions.DictionaryKeyPolicy = JsonNamingPolicy.CamelCase);
builder.Services.AddViewModelComposition(options => options.ResponseSerialization.UseOutputFormatters = true);

var app = builder.Build();

app.MapCompositionHandlers().WithTransactionalSession();

app.Run();
