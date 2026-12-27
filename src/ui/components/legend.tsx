import { STATE_WORDS } from "../format";
import { ORDER } from "./distribution";
import { StateMark } from "./state-mark";

export function Legend() {
  return (
    <ul className="legend" aria-label="Key">
      {ORDER.map((state) => (
        <li key={state}>
          <StateMark state={state} label="" />
          {STATE_WORDS[state]}
        </li>
      ))}
    </ul>
  );
}
