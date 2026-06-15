# Prototype Instructions

Run the local server yourself and open the preview in the in-app browser. Do not give the user server-start instructions when you can run it.

Before making substantial visual changes, use the Product Design plugin's `get-context` skill when the visual source is unclear or no longer matches the current goal. When the user gives durable prototype-specific design feedback, preferences, or decisions, record them in `AGENTS.md`.

When implementing from a selected generated mock, treat that image as the source of truth for layout, component anatomy, density, spacing, color, typography, visible content, and hierarchy.

Transformer placement rule: when attaching a transformer to an existing tower or line endpoint, automatically choose the transformer terminal closest to the target endpoint based on the transformer's actual placement side. The chosen transformer terminal must land exactly on the tower/endpoint coordinate; the transformer center must never be used as the attachment point.
