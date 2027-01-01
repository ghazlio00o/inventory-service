# Local Inventory on kind

Use a dedicated single-node Linux amd64 kind cluster with dynamic storage class `standard`, Docker Desktop (Linux containers, docker image save --platform support), kind, kubectl, Git and PowerShell 7.4+ on PATH. Prepare the clean sibling Gateway checkout at the [root README](../README.md) revision. This isolated stack includes one Gateway. Keep it separate from a shared platform.

## Deploy

Run in the repository root. Choose an unused cluster name, namespace and local image tags. Use a new kubeconfig path if setting KUBECONFIG. Skip cluster creation for an existing dedicated cluster.

```powershell
kind create cluster --name inventory-local
kubectl --context kind-inventory-local get nodes
kubectl --context kind-inventory-local get storageclass
pwsh -NoProfile -File kubernetes/build.ps1
pwsh -NoProfile -File kubernetes/deploy.ps1
kubectl --context kind-inventory-local -n inventory-local get pods,pvc,services,jobs
```

The scripts accept -Cluster. Build also accepts -Kind and -GatewayDir. Deploy accepts -Namespace and refuses an existing namespace without the inventory-managed=inventory-deploy label. Set INVENTORY_KIND_CLUSTER and INVENTORY_NAMESPACE to matching values for verification and adapt kubectl commands. The context is kind- followed by the cluster name.

Build imports local images into the control-plane node. For a new build use new tags consistently in build.ps1 and the manifests. Deploy starts PostgreSQL and Kafka StatefulSets, waits for the bootstrap Job and starts seven Deployments. Leave the completed Job in place. The internal services are db:5432, kafka:9092, inventory-service:8083, dashboard:58114, grpc:50051 and gateway:8080. The registration worker restores the in-memory mapping.

## Verification and recovery

```powershell
kubectl --context kind-inventory-local -n inventory-local port-forward --address 127.0.0.1 svc/gateway 58484:8080
```

From a second terminal, check the registry and readiness. Ctrl+C closes the tunnel.

```powershell
Invoke-RestMethod http://127.0.0.1:58484/registry/services
Invoke-RestMethod http://127.0.0.1:58484/inventory/health/ready
```

On disposable data only, run `py -3.11 kubernetes/verify.py` with kubectl exec permission. Each successful run retains one product, two released reservations and their histories. It compares REST, Gateway, gRPC, authenticated dashboard, SQL, Kafka and projection data.

```powershell
kubectl --context kind-inventory-local -n inventory-local logs job/bootstrap
kubectl --context kind-inventory-local -n inventory-local get events --sort-by=.metadata.creationTimestamp
kubectl --context kind-inventory-local -n inventory-local rollout restart deployment/inventory-service
kubectl --context kind-inventory-local -n inventory-local rollout status deployment/inventory-service
```

Check storage binding, image imports, job completion and worker logs before restarting. Recheck readiness after a restart. Seven PVCs persist PostgreSQL, Kafka, the generated owner password and four role configurations. Role files mount read-only in application pods. Restrict volume, node and exec access. Back up all seven together. Deleting the namespace, PVCs or cluster can destroy data. Never run the Windows installer on these stores. ClusterIP and namespaces alone provide no network isolation. Keep the registry private. This setup has no high availability.
