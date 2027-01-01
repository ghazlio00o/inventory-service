"""Lab 4 gRPC adapter for the local Inventory HTTP service."""

import argparse
import os, signal, threading, re
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException
import json
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener

import grpc
from google.protobuf import descriptor_pb2, descriptor_pool, message_factory


value = os.getenv("GRPC_PORT", "50051")
if not re.fullmatch("[1-9][0-9]{0,4}", value) or int(value)>65535:
    raise ValueError("Invalid GRPC_PORT")
container = os.getenv("INVENTORY_DOCKER") == "1"
GRPC_PROBE_TARGET = f"127.0.0.1:{value}"
GRPC_BIND_ADDRESS = f"0.0.0.0:{value}" if container else GRPC_PROBE_TARGET
WRITER_HOST = "inventory-service" if container else "127.0.0.1"

SERVICE = "inventory.order.v1.OrderInventory"
METHOD = f"/{SERVICE}/CheckAvailability"
UPSTREAM_TIMEOUT = 5


def message_types():
    """Build the CheckAvailability message subset of order_inventory.proto."""
    schema = descriptor_pb2.FileDescriptorProto(
        name="order_inventory.proto", package="inventory.order.v1", syntax="proto3"
    )
    field = descriptor_pb2.FieldDescriptorProto
    item = schema.message_type.add(name="StockItem")
    item.field.add(name="product_id", number=1, type=field.TYPE_INT32)
    item.field.add(name="quantity", number=2, type=field.TYPE_INT32)
    request = schema.message_type.add(name="CheckAvailabilityRequest")
    request.field.add(
        name="items", number=1, type=field.TYPE_MESSAGE, label=field.LABEL_REPEATED,
        type_name=".inventory.order.v1.StockItem",
    )
    response = schema.message_type.add(name="CheckAvailabilityResponse")
    response.field.add(name="available", number=1, type=field.TYPE_BOOL)
    pool = descriptor_pool.DescriptorPool()
    pool.Add(schema)
    return tuple(
        message_factory.GetMessageClass(pool.FindMessageTypeByName(f"{schema.package}.{name}"))
        for name in (request.name, response.name)
    )


CheckRequest, CheckResponse = message_types()


def abort(context, status, message, reason=None):
    if reason:
        context.set_trailing_metadata((("inventory-error-reason", reason),))
    context.abort(status, message)


def check_availability(request, context, inventory_port):
    if not 1 <= len(request.items) <= 100:
        abort(context, grpc.StatusCode.INVALID_ARGUMENT, "Invalid stock request.", "VALIDATION_ERROR")

    items = [{"productId": item.product_id, "quantity": item.quantity} for item in request.items]
    upstream = Request(
        f"http://{WRITER_HOST}:{inventory_port}/api/inventory/check",
        data=json.dumps({"items": items}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    remaining = context.time_remaining()
    if remaining is not None and remaining <= 0:
        abort(context, grpc.StatusCode.DEADLINE_EXCEEDED, "Call deadline exceeded.")
    timeout = UPSTREAM_TIMEOUT if remaining is None else min(UPSTREAM_TIMEOUT, remaining)

    try:
        # The local Inventory request should bypass the host's HTTP proxy.
        with build_opener(ProxyHandler({})).open(upstream, timeout=timeout) as response:
            payload = json.load(response)
    except HTTPError as error:
        error.close()
        if error.code == 400:
            abort(context, grpc.StatusCode.INVALID_ARGUMENT, "Invalid stock request.", "VALIDATION_ERROR")
        if error.code == 503:
            abort(context, grpc.StatusCode.UNAVAILABLE, "Inventory temporarily unavailable.")
        abort(context, grpc.StatusCode.INTERNAL, "Inventory request failed.", "INTERNAL_ERROR")
    except (URLError, OSError) as error:
        if isinstance(error, TimeoutError) or (
            isinstance(error, URLError) and isinstance(error.reason, TimeoutError)
        ):
            abort(context, grpc.StatusCode.DEADLINE_EXCEEDED, "Inventory request timed out.")
        abort(context, grpc.StatusCode.UNAVAILABLE, "Inventory temporarily unavailable.")
    except (HTTPException, ValueError):
        abort(context, grpc.StatusCode.INTERNAL, "Invalid Inventory response.", "INTERNAL_ERROR")

    if not isinstance(payload, dict) or type(payload.get("available")) is not bool:
        abort(context, grpc.StatusCode.INTERNAL, "Invalid Inventory response.", "INTERNAL_ERROR")
    return CheckResponse(available=payload["available"])


def serve(inventory_port):
    server = grpc.server(ThreadPoolExecutor(max_workers=4), options=(("grpc.so_reuseport", 0),))
    handler = grpc.unary_unary_rpc_method_handler(
        lambda request, context: check_availability(request, context, inventory_port),
        request_deserializer=CheckRequest.FromString,
        response_serializer=CheckResponse.SerializeToString,
    )
    server.add_generic_rpc_handlers((
        grpc.method_handlers_generic_handler(SERVICE, {"CheckAvailability": handler}),
    ))
    server.add_insecure_port(GRPC_BIND_ADDRESS)
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    server.start()
    print(
        f"Lab 4 gRPC listening on {GRPC_BIND_ADDRESS}. Inventory HTTP port: {inventory_port}.",
        flush=True,
    )
    try:
        while not stop.wait(.25):
            pass
    finally:
        server.stop(grace=6).wait()


def probe(product_id, quantity, expected):
    with grpc.insecure_channel(GRPC_PROBE_TARGET) as channel:
        call = channel.unary_unary(
            METHOD,
            request_serializer=CheckRequest.SerializeToString,
            response_deserializer=CheckResponse.FromString,
        )
        request = CheckRequest(items=[{"product_id": product_id, "quantity": quantity}])
        result = call(request, timeout=6)
        if result.available != expected:
            raise RuntimeError(f"Expected available={expected}, got {result.available}.")
    print(f"CheckAvailability returned available={result.available}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory-port", type=int, default=os.getenv("PORT", "8083"), help="Local Inventory HTTP port.")
    parser.add_argument(
        "--probe", nargs=3, metavar=("PRODUCT_ID", "QUANTITY", "EXPECTED"),
        help="Test with a real product ID, quantity, and expected true or false.",
    )
    args = parser.parse_args()
    if args.probe:
        product_id, quantity, expected = args.probe
        if expected not in ("true", "false"):
            parser.error("EXPECTED must be true or false.")
        probe(int(product_id), int(quantity), expected == "true")
    else:
        if not 1 <= args.inventory_port <= 65535 or args.inventory_port == int(value):
            parser.error("--inventory-port must be in 1..65535 and differ from GRPC_PORT.")
        serve(args.inventory_port)

