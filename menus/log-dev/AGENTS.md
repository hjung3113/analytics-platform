# menus/log-dev/ — products, not samples

- Build features to the product scope their issues and docs set (for example [`log-knowledge/docs/search.md`](log-knowledge/docs/search.md)). "Touch a menu screen only as far as the platform contract it verifies" does not apply here. Reason: the sample rule would cut a product's features short, and its size is not a sign of over-building.
- Every other menu rule still applies ([`menus/AGENTS.md`](../AGENTS.md)). In `log-cross` and `log-my-work`, only the VF screens (`log-defects`, `log-my-queue`, ADR-0181) are built; their other planned menus add screens only by a separate request.
- A general-purpose piece found here still goes to the SDK by the root promotion rule; product scope does not make it menu-local.
