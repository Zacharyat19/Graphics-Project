# Ray Tracing Harmonic Functions

Intro to Computer Graphics final project by Zachary Taylor, Aubrey Koch and Yu-Cheng Liu.

We are implementing **Harnack tracing** from *Ray Tracing Harmonic Functions* (Gillespie, Yang, Botsch, Crane, SIGGRAPH 2024) in C++ and OpenGL. All ray tracing runs in a GLSL fragment shader drawn on a full-screen quad. We compare it against a fixed-step ray marching baseline.

## Scope

- Two kinds of scenes:
  1. **Spherical harmonics:** level sets of harmonic polynomials from the paper, inside the unit ball.
  2. **Nonplanar polygons:** the smooth surface spanning a closed 3D loop, rendered as the 2π level set of the loop's solid angle.
- Three tracers:
  - **Harnack tracing:** the paper's Algorithm 1, plus Algorithm 2 for angle-valued functions like the solid angle.
  - **Original Fixed-step ray marching:** the baseline.
  - **Wrapped Fixed-step ray marching:** handles 4π angular wraparound.
- A comparison of frame time, average steps per pixel and missing surface (holes), checked against the authors' released shaders.

## Features

Working now:

- Ray tracing in the fragment shader: one ray per pixel, built from the camera's inverse view-projection matrix.
- **Three spherical harmonic scenes**, chosen with the **1, 2, 3** keys. Each renders the level `f = 0` inside the unit ball:

  | Key | Function | Surface |
  | --- | --- | --- |
  | 1 | `y(x² − z²)` (paper Eq. 8) | three planes crossing at the center |
  | 2 | `z(2z² − 3x² − 3y²)` (`Y₃⁰`) | a plane and a cone |
  | 3 | `35z⁴ − 30z²r² + 3r⁴` (`Y₄⁰`) | two nested cones |

- **Five nonplanar polygon scenes**, chosen with the **4, 5, 6, 7, 8** keys. Each renders the smooth surface spanning a closed loop: the 2π level set of the loop's solid angle.

  | Key | Polygon | Surface |
  | --- | --- | --- |
  | 4 | nonplanar octagon (the authors' example), corners alternating between `y = 0` and `y = 1` | a curved, crown-shaped sheet |
  | 5 | flat quad (an arrowhead in the plane `y = 0`) | flat: a check that the method is correct |
  | 6 | bent quad (the same arrowhead with its corners lifted slightly) | a gently curved sheet |
  | 7 | saddle quad | a curved quadrilateral with alternating corner heights |
  | 8 | star | a ten vertex surface with multiple curved regions |

- **Harnack tracing:** the paper's Algorithm 1 for the spherical harmonics, and Algorithm 2 for the polygons' angle-valued solid angle. Both step by the largest distance guaranteed not to cross the surface.
- **Fixed-step ray marching** (baseline): steps by `eta` until the ray crosses a target level, then refines the hit with bisection.
- **Wrapped fixed-step ray marching:** handles the 4π wrapping of solid angles and validates the hit to reduce false surfaces.
- **M key** to cycle between Harnack tracing, original fixed-step marching and wrapped fixed-step marching.
- **N key** to switch between regular shading and RGB normal visualization.
- Numerical safeguards for the Biot–Savart gradient near polygon vertices and edges.
- Step size (`eta`) adjustable with the arrow keys, to show the trade-off between speed and holes.
- Lambert + ambient shading with normals from the function's gradient, lit from both sides.
- Orbit camera: drag to rotate, Ctrl-drag to pan, scroll to zoom.

Planned:

- Side-by-side comparison of Harnack and fixed-step on all scenes.
- A heatmap mode that colors each pixel by its step count.
- On-GPU measurements: frame time from timer queries, and average steps per pixel.
- Stretch goals: over-stepping acceleration, a comparison of stopping conditions, and more of the paper's scenes (polygons with holes, knots, point clouds, gyroid).

## How it works

The C++ program draws a single quad that covers the window, so the fragment shader runs once for every pixel. For each pixel, `shaders/raytrace.frag`:

1. **Builds a ray.** The pixel's screen position is unprojected through the inverse view-projection matrix at the near and far planes, giving the ray's origin and direction.
2. **Clips the ray to a bounding sphere.** Solving `|origin + t·dir − center| = radius` gives where the ray enters (`tMin`) and leaves (`tMax`) the sphere. The spherical harmonics use the unit ball. For a polygon, the C++ side computes a sphere around its corners: centered on their average, with the farthest corner's distance plus a little padding as the radius. The spanning surface always stays inside the corners' convex hull, so it fits. Rays that miss the sphere are drawn black.
3. **Finds where the ray hits the surface**, using the selected method:
   - **Harnack tracing:** at each point, Harnack's inequality gives a step size `rho` that cannot cross the surface. It uses `R(x)`, how far the bound holds, and `c()`, a lower bound on `f` in that region. Steps get smaller near the surface, and the ray stops when it is about `EPSILON` away from it (`|f − target| ≤ EPSILON · |∇f|`). For the polygons, Harnack's inequality also bounds the gradient (`|∇f| ≤ 3 (f − c) / R`), so `∇f` is only computed on steps where that test can pass. Scenes 1–3 skip this check, since their exact gradient is cheaper than the check.
     - **Spherical harmonics (Algorithm 1):** the target is `f = F_STAR`, with `R(x) = 1.25 − |x|`. Each scene has its own bound `c()`: its minimum over the unit ball (from the paper's supplement) times `1.25^degree`.
     - **Polygons (Algorithm 2):** `f` is the solid angle of the loop, computed by splitting the polygon into a fan of triangles around its average corner and adding up their solid angles (paper Eq. 10). The solid angle wraps around every 4π, so the surface is every level `2π + 4πk`. Each step stays safe from both the nearest level below `f` and the nearest level above it. `R(x)` is the distance to the loop, and `c() = −4π`. A ray that comes within `EPSILON` of the loop counts as a hit since every level set meets there. Harnack tracing only needs the solid angle modulo 4π, so it multiplies the triangles `atan2` arguments as complex numbers and takes a single `atan2` at the end (following the authors implementation).
   - **Fixed-step marching:** steps by `eta` until the ray crosses a target level between two samples (a sign change of `f − F_STAR`, or for the polygons, a change in which band between levels `f` is in), then bisection narrows down the exact hit.
   - **Wrapped fixed-step marching:** for polygons, wraps the difference between `f` and the target level into `[-2π, 2π)`. It checks for sign changes while rejecting large angular jumps, then refines the hit with bisection and validates it using the angular residual and gradient.
4. **Shades the hit.** The gradient of `f` at the hit point gives the surface normal: the exact derivatives of the polynomials for the spherical harmonics, and the exact Biot–Savart formula for the polygons (paper Eq. 11), because finite differences break at the solid angle's 4π jumps. The normal is flipped to face the camera, so surfaces are lit from both sides. Brightness is `0.3` ambient plus `0.7` times how directly the normal faces a fixed light (`max(dot(n, l), 0)`). The Biot–Savart formula is rewritten in an equivalent form with checks to avoid division by zero near polygon vertices and edges. Pressing N displays the original surface normal as an RGB color (`0.5 * n + 0.5`) before it is flipped to face the camera.

Pixels whose ray never reaches the surface are drawn black. No mesh is stored anywhere: changing `f` changes the shape. Harnack tracing requires `f` to be harmonic (its second derivatives sum to zero): the spherical harmonics are harmonic everywhere, and the solid angle is harmonic everywhere except on the loop itself.

**Fixed-step marching on the polygons** shows two artifacts of naive marching on a function that wraps around:
- **False surfaces:** the solid angle jumps by 4π across the fan of triangles used to compute it. That jump also looks like a level crossing, so fixed-step draws the fan as if it were a surface (visible on scenes 4 and 6).
- **A missing flat quad:** on scene 5, the surface sits exactly on the jump, so the values on either side wrap to the same band and no crossing is detected. The flat quad does not appear in fixed-step mode.

Harnack tracing's Algorithm 2 handles the wrapping correctly and has neither problem. The wrapped fixed-step method also reduces false surfaces and recovers the missing flat quad in our tests, but it can still miss intersections when the step size is too large.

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

To benchmark, run `./learnply2 --benchmark [file]`. It renders every scene with Harnack tracing and fixed-step marching (eta 0.04, 0.01, 0.0025) offscreen at 1280x720 with the benchmark camera (B key), writes one row per run to a CSV (default `benchmarks.csv`), and exits without opening a window. Columns: median GPU time over 50 draws, average steps (all traced pixels and hits only), 95th percentile and max steps, and hit percentage.

To save screenshots of the same runs, run `./learnply2 --screenshots [dir]`. It also adds the original fixed-step marcher on scenes 4-8 (to show its false surfaces), and renders each run in the shaded, normals, and heatmap views from the benchmark camera at 1280x720 and saves them as PNGs with the F12 naming in `dir` (default: working directory), which must already exist.

The program needs OpenGL 3.3 or newer. It opens a window showing scene 1, ray traced with Harnack tracing. Shader compile errors are printed in the terminal at startup.

### Controls

- **Left-drag:** rotate the camera
- **Ctrl + left-drag:** pan
- **Scroll:** zoom
- **1, 2, 3:** choose a spherical harmonic scene (see the tables above)
- **4, 5, 6, 7, 8:** choose a polygon scene
- **M:** cycle between Harnack tracing (the default), original fixed-step marching and wrapped fixed-step marching. On scenes 1-3 both fixed-step modes are the same, since the wrapping only applies to the polygons.
- **N:** toggle RGB surface normal visualization
- **H:** toggle step-count heatmap (viridis colors, log scale from 0 to 8192 steps, with a legend on the right screen edge with ticks at 1, 10, 100 and 1000)
- **S:** print step counts for the current view (rendered offscreen). Steps are not equal work: a Harnack step evaluates `f`, its gradient, `R` and `c`, while a fixed-step step evaluates `f` once, and its bisection steps are not counted. Compare speed with GPU time (C key). Both methods stop a ray after 8192 steps and count it as a miss.
- **C:** toggle continuous rendering (redraws every frame with vsync off, and avg GPU time in the title (updated every half second))
- **Up / Down arrows:** double / halve the fixed step size `eta` (starts at 0.01, range 0.00125 to 0.64). Only affects fixed-step marching.
- **P:** switch between perspective and orthographic
- **R:** reset the camera
- **B:** benchmark camera: an oblique view that fits the current scene (the default camera sees the plane `y = 0` edge-on)
- **F12:** save the next frame as a PNG (`screenshot_s<scene>_m<method>_eta<eta>_d<display mode>.png` in the working directory)
- **Esc:** quit
