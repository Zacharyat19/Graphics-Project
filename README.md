# Ray Tracing Harmonic Functions

Intro to Computer Graphics final project by Zachary Taylor, Aubrey Koch and Yu-Cheng Liu.

We are implementing **Harnack tracing** from *Ray Tracing Harmonic Functions* (Gillespie, Yang, Botsch, Crane, SIGGRAPH 2024) in C++ and OpenGL. All ray tracing runs in a GLSL fragment shader drawn on a full-screen quad. We compare it against a fixed-step ray marching baseline.

## Scope

- Two kinds of scenes:
  1. **Spherical harmonics:** level sets of harmonic polynomials from the paper, inside the unit ball.
  2. **Nonplanar polygons:** the smooth surface spanning a closed 3D loop, rendered as the 2π level set of the loop's solid angle.
- Two tracers:
  - **Harnack tracing:** the paper's Algorithm 1, plus Algorithm 2 for angle-valued functions like the solid angle.
  - **Fixed-step ray marching:** the baseline.
- A comparison of the two on frame time, average steps per pixel and missing surface (holes), checked against the authors' released shaders.

## Features

Working now:

- Ray tracing in the fragment shader: one ray per pixel, built from the camera's inverse view-projection matrix.
- **Three spherical harmonic scenes**, chosen with the **1, 2, 3** keys. Each renders the level `f = 0` inside the unit ball:

  | Key | Function | Surface |
  | --- | --- | --- |
  | 1 | `y(x² − z²)` (paper Eq. 8) | three planes crossing at the center |
  | 2 | `z(2z² − 3x² − 3y²)` (`Y₃⁰`) | a plane and a cone |
  | 3 | `35z⁴ − 30z²r² + 3r⁴` (`Y₄⁰`) | two nested cones |

- **Harnack tracing** (the paper's Algorithm 1): steps by the largest distance guaranteed not to cross the surface.
- **Fixed-step ray marching** (baseline): steps by `eta`, detects a sign change in either direction, then refines the hit with bisection.
- **M key** to switch between the two tracers.
- Step size (`eta`) adjustable with the arrow keys, to show the trade-off between speed and holes.
- Lambert + ambient shading with normals from the function's gradient, lit from both sides.
- Orbit camera: drag to rotate, Ctrl-drag to pan, scroll to zoom.

Planned:

- Side-by-side comparison of Harnack and fixed-step on the spherical harmonic scenes.
- The nonplanar polygon scene: solid angle, Algorithm 2 (angle-valued Harnack tracing) and Biot–Savart normals.
- A heatmap mode that colors each pixel by its step count.
- On-GPU measurements: frame time from timer queries, and average steps per pixel.
- Stretch goals: over-stepping acceleration, a comparison of stopping conditions, and more of the paper's scenes (polygons with holes, knots, point clouds, gyroid).

## How it works

The C++ program draws a single quad that covers the window, so the fragment shader runs once for every pixel. For each pixel, `shaders/raytrace.frag`:

1. **Builds a ray.** The pixel's screen position is unprojected through the inverse view-projection matrix at the near and far planes, giving the ray's origin and direction.
2. **Clips the ray to the unit ball.** Solving `|origin + t·dir| = 1` gives where the ray enters (`tMin`) and leaves (`tMax`) the ball. Rays that miss the ball are drawn black.
3. **Finds where the ray hits the surface** `f(x) = F_STAR`, using the selected method:
   - **Harnack tracing:** at each point, Harnack's inequality gives a step size `rho` that cannot cross the surface. It uses `R(x) = 1.25 − |x|` (how far the bound holds) and `c()`, a lower bound on `f` in that region. Each scene has its own bound: its minimum over the unit ball (from the paper's supplement) times `1.25^degree`. Steps get smaller near the surface, and the ray stops when `|f − F_STAR| ≤ EPSILON · |∇f|`, about `EPSILON` away from it.
   - **Fixed-step marching:** steps by `eta` until `f − F_STAR` changes sign, then bisection narrows down the exact hit.
4. **Shades the hit.** The gradient of `f` at the hit point gives the surface normal, flipped to face the camera so surfaces are lit from both sides. Brightness is `0.3` ambient plus `0.7` times how directly the normal faces a fixed light (`max(dot(n, l), 0)`).

Pixels whose ray never reaches the surface are drawn black. No mesh is stored anywhere: changing `f` changes the shape. Harnack tracing requires `f` to be harmonic (its second derivatives sum to zero), which all three scene functions are.

## Building

You need CMake and a C++ compiler. GLFW, GLM and GLAD are included in the repo.

```bash
mkdir build
cd build
cmake ..
```

- **Linux / macOS:** run `make` in the `build` directory. Some Linux distributions need extra packages for GLFW; CMake lists them during the step above.
- **Windows:** open the generated Visual Studio solution (`.sln` or `.slnx`) in `build`, right-click `learnply2` in Solution Explorer and choose **Build**.

Shaders are embedded in the executable when the project is configured. If you add a shader, add it to `RESOURCES` in `CMakeLists.txt` and re-run `cmake ..`. If you add a source file, add it to `add_executable` in the same file.

## Running

From the `build` directory:

```bash
./learnply2
```

In Visual Studio, right-click `learnply2`, choose **Set as Startup Project**, then press F5.

The program needs OpenGL 3.3 or newer. It opens a window showing scene 1, ray traced with Harnack tracing. Shader compile errors are printed in the terminal at startup.

### Controls

- **Left-drag:** rotate the camera
- **Ctrl + left-drag:** pan
- **Scroll:** zoom
- **1, 2, 3:** choose the spherical harmonic scene (see the table above)
- **M:** switch between Harnack tracing (the default) and fixed-step marching
- **Up / Down arrows:** double / halve the fixed step size `eta` (starts at 0.01, range 0.00125 to 0.64). Only affects fixed-step marching.
- **P:** switch between perspective and orthographic
- **R:** reset the camera
- **Esc:** quit
