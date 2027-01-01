#Requires -Version 7.4
param(
    [ValidatePattern('^[a-z0-9][a-z0-9-]*$')][string]$Cluster = 'inventory-local',
    [ValidatePattern('^[a-z0-9][a-z0-9-]*$')][string]$Namespace = 'inventory-local'
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$ns = $Namespace
function Invoke-InventoryKube {
    kubectl --context "kind-$Cluster" -n $ns @args
}
if ((Invoke-InventoryKube get node "$Cluster-control-plane" -o name) -ne "node/$Cluster-control-plane") { throw 'Wrong kind node' }
if (!(Invoke-InventoryKube get namespace $ns --ignore-not-found -o name)) {
    Invoke-InventoryKube create namespace $ns
    Invoke-InventoryKube label namespace $ns inventory-managed=inventory-deploy
}
if ((Invoke-InventoryKube get namespace $ns -o jsonpath='{.metadata.labels.inventory-managed}') -ne 'inventory-deploy') { throw 'This namespace is not managed by Inventory deployment scripts' }
Invoke-InventoryKube apply -f "$PSScriptRoot/storage.yaml"
foreach ($name in 'db','kafka') {
    Invoke-InventoryKube rollout status "statefulset/$name" --timeout=200s
}
Invoke-InventoryKube exec kafka-0 -c kafka '--' /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092 --list
Invoke-InventoryKube apply -f "$PSScriptRoot/bootstrap.yaml"
Invoke-InventoryKube wait --for=condition=complete job/bootstrap --timeout=180s
Invoke-InventoryKube apply -f "$PSScriptRoot/apps.yaml"
Invoke-InventoryKube wait --for=condition=available deployments --all --timeout=180s
Invoke-InventoryKube get 'pods,pvc,services'
