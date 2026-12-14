import { useId } from 'react';

export const LoginIslandPulse = () => {
  const id = useId();
  return (
    <div aria-hidden="true" className="login-island">
      <svg viewBox="0 0 300 132" fill="none">
        <defs>
          <path
            id={id}
            pathLength={400}
            d="M2 76H35l5 -5 5 5h8l6 10 8 -32 7 24 5 -2H220l5 -5 5 5h4l6 10 8 -32 7 24 5 -2H298"
          />
        </defs>
        <g strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8">
          <use href={'#' + id} stroke="#15726c" opacity=".2" />
          <use
            href={'#' + id}
            data-testid="login-access-progress"
            stroke="#077d72"
            className="login-island-trace"
          />
          <use href={'#' + id} stroke="#efa624" strokeWidth="5.5" className="login-island-spark" />
        </g>
        <circle
          className="login-island-ring"
          cx="150"
          cy="66"
          r="56"
          stroke="#168b81"
          strokeWidth="1.5"
        />
        <circle cx="150" cy="66" r="61" stroke="#166259" strokeOpacity=".18" />
      </svg>
    </div>
  );
};
