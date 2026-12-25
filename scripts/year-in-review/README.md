# ALL PLAYS Year in Review

Generate an HTML preview and unsent email draft for one player using Python 3.10+ and the standard library. Run from this directory with a new output directory outside the repository.

```sh
python3 test_render.py
python3 render.py example.json "$HOME/example-season-draft"
```

The example uses fictional IDs. Open Review.html locally. Review.eml includes an inline logo and a plain text alternative. The renderer contacts no services and sends no email.

## Preparing a family edition

Keep real input, output and replay data outside the repository. Use only approved game records and check the intended recipient separately. Write the story from recorded events and label team statistics separately from player statistics. Do not infer minutes from appearance counts.

- Each game contains an ID, ISO date, opponent, team score, opponent score and a null recording field. Supply at least one game and personal moment.
- Each moment contains the game ID, heading, story, fallback button text and a list of label and URL pairs. Use a verified ALL PLAYS event clip from the matching team and game. Leave the list empty for a report link. The renderer validates URL structure only. Confirm access and timing separately.
- The first moment uses the feature and reflection. Include at most one team memory. The monthly chart uses team goals.
