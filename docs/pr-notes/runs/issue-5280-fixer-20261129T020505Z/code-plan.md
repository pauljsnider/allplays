# Code plan

1. Add failing contract assertions for the explicit completion output and downstream gates.
2. Add a successful workflow-facing verifier regression beside the existing exit-zero partial deployment regression.
3. Add a stable ID/output to the serialized Firebase deploy step and emit proof immediately after verified completion.
4. Require the proof in Pages and release-marker job conditions without changing marker SHA payloads or staged ordering.
5. Run the two focused Vitest files and the workflow policy validator.
